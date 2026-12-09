"""
Dreamnet.ai - Main application
The Featherless proxy (user accounts, credits, priority queue, admin and user
panels) plus the private Dreamnet writing studio served at /.
"""
import os
import logging
import time

# Load .env before the app modules read their settings at import time.
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
import uvicorn

import app.media_tools as media_tools
from app.database import init_db, get_user_by_username
from app.auth import hash_password, verify_password, needs_rehash, create_session, destroy_session, get_session_from_request
from app.cache import ResponseCache
from app.queue_manager import QueueManager
from app.api_routes import router as api_router, init_routes
from app.admin_routes import router as admin_router, init_admin
from app.user_routes import router as user_router, init_user
from app.studio import router as studio_router, init_studio_db
from app.jarvis import router as jarvis_router
import app.launch as launch

# Config
FEATHERLESS_API_BASE = os.getenv("FEATHERLESS_API_BASE", "https://api.featherless.ai/v1")


def _clean_key(raw: str) -> str:
    """The key as pasted into Render can carry spaces, a line break, quotes or a "Bearer " prefix: drop them."""
    k = (raw or "").strip().strip('"').strip("'").strip()
    if k.lower().startswith("bearer "):
        k = k[7:].strip()
    return k


FEATHERLESS_API_KEY = _clean_key(os.getenv("FEATHERLESS_API_KEY", ""))
MAX_CONCURRENT_CONNECTIONS = int(os.getenv("MAX_CONCURRENT_CONNECTIONS", "16"))
CACHE_TTL = int(os.getenv("CACHE_TTL", "60"))
HOST = os.getenv("HOST", "0.0.0.0")
PORT = int(os.getenv("PORT", "8080"))
DATABASE_PATH = os.getenv("DATABASE_PATH", "proxy.db")
MAX_TOKENS = int(os.getenv("MAX_TOKENS", "32768"))
PROMOTE_AFTER_SECONDS = float(os.getenv("PROMOTE_AFTER_SECONDS", "120"))
# Set to 1 when Dreamnet runs on a public host (render.yaml does this): it then
# refuses a default admin password and only sends the login cookie over HTTPS.
HOSTED = os.getenv("DREAMNET_HOSTED", "") == "1"

import app.database as database
database.DB_PATH = DATABASE_PATH

# The route modules captured ``DB_PATH`` at import time via ``from app.database
# import DB_PATH``-style imports inside their own module. Re-point them at the
# configured database so the whole app uses one consistent DB even when
# DATABASE_PATH differs from the default.
import app.api_routes as _api_routes
import app.admin_routes as _admin_routes
import app.user_routes as _user_routes
import app.auth as _auth
import app.studio as _studio
for _mod in (_api_routes, _admin_routes, _user_routes, _auth, _studio, launch):
    _mod.DB_PATH = DATABASE_PATH

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("featherless-proxy")

cache = ResponseCache(ttl=CACHE_TTL)
queue_mgr = QueueManager(max_connections=MAX_CONCURRENT_CONNECTIONS,
                         promote_after_seconds=PROMOTE_AFTER_SECONDS)
http_client: httpx.AsyncClient | None = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global http_client
    await init_db(DATABASE_PATH)
    await init_studio_db(DATABASE_PATH)
    await launch.migrate(DATABASE_PATH)

    # Create default admin if no users exist
    from app.database import list_users, create_user
    users = await list_users(DATABASE_PATH)
    if not users:
        admin_pw = os.getenv("ADMIN_PASSWORD", "admin")
        if HOSTED and (len(admin_pw) < 8 or admin_pw in ("admin", "change-me")):
            raise RuntimeError("Set ADMIN_PASSWORD to a password of at least 8 characters before putting Dreamnet online.")
        await create_user(DATABASE_PATH, "admin", hash_password(admin_pw), is_admin=1, credits=0, credit_limit=0)
        logger.info("Created default admin user 'admin' (set ADMIN_PASSWORD to change the default)")

    http_client = httpx.AsyncClient(timeout=httpx.Timeout(connect=30.0, read=300.0, write=30.0, pool=30.0))
    init_routes(cache, queue_mgr, http_client, FEATHERLESS_API_BASE, FEATHERLESS_API_KEY, MAX_CONCURRENT_CONNECTIONS, MAX_TOKENS)
    init_admin(queue_mgr, cache)
    init_user(queue_mgr)
    await queue_mgr.start()
    await cache.start_cleanup()
    import asyncio
    import app.gpu as gpu
    gpu_watch = asyncio.create_task(gpu.idle_watch(lambda: http_client))
    logger.info(f"Proxy started on {HOST}:{PORT} (max_conn={MAX_CONCURRENT_CONNECTIONS})")
    yield
    gpu_watch.cancel()
    await cache.stop_cleanup()
    await queue_mgr.stop()
    await http_client.aclose()


BASE_DIR = Path(__file__).resolve().parent

app = FastAPI(title="Dreamnet.ai", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=str(BASE_DIR / "static")), name="static")
_studio.portraits.PORTRAIT_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/portraits", StaticFiles(directory=str(_studio.portraits.PORTRAIT_DIR)), name="portraits")


@app.middleware("http")
async def private_pictures(request: Request, call_next):
    # Portraits and scene pictures are private: only a signed-in session sees them.
    if request.url.path.startswith("/portraits/"):
        q = request.query_params  # a short-lived signed link, so an online model can fetch one picture
        signed = q.get("sig") and media_tools.check_link(request.url.path, q.get("exp"), q.get("sig"))
        if not signed and not await get_session_from_request(DATABASE_PATH, request):
            return JSONResponse({"error": "Not authenticated"}, status_code=401)
    return await call_next(request)

templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))

# Register routers
app.include_router(api_router)
app.include_router(admin_router)
app.include_router(user_router)
app.include_router(studio_router)
app.include_router(launch.router)  # /api/signup and the public pricing, trust and legal pages
app.include_router(jarvis_router)  # /jarvis and /api/jarvis: the read-only operations page


# --- Auth routes ---

# Failed sign-ins per username, so a password can't be guessed over the internet.
LOGIN_MAX_FAILURES = 10
LOGIN_WINDOW_SECONDS = 15 * 60
_login_failures: dict[str, list[float]] = {}


def _recent_failures(username: str) -> list[float]:
    cutoff = time.time() - LOGIN_WINDOW_SECONDS
    recent = [t for t in _login_failures.get(username, []) if t > cutoff]
    if recent:
        _login_failures[username] = recent
    else:
        _login_failures.pop(username, None)
    return recent

@app.post("/api/login")
async def login(request: Request):
    body = await request.json()
    username = body.get("username", "")
    password = body.get("password", "")
    if len(_recent_failures(username)) >= LOGIN_MAX_FAILURES:
        return JSONResponse({"error": "Too many wrong passwords. Try again in 15 minutes."}, status_code=429)
    user = await get_user_by_username(DATABASE_PATH, username)
    if not user or not verify_password(password, user["password_hash"]):
        _login_failures.setdefault(username, []).append(time.time())
        return JSONResponse({"error": "Invalid credentials"}, status_code=401)
    _login_failures.pop(username, None)
    if not user["enabled"]:
        return JSONResponse({"error": "Account disabled"}, status_code=403)
    # Transparently upgrade legacy/low-cost password hashes on successful login.
    if needs_rehash(user["password_hash"]):
        from app.database import update_user
        await update_user(DATABASE_PATH, user["id"], password_hash=hash_password(password))
    token = await create_session(DATABASE_PATH, user["id"], user["username"], user["is_admin"])
    resp = JSONResponse({"ok": True, "is_admin": bool(user["is_admin"]), "username": user["username"]})
    resp.set_cookie("session", token, httponly=True, max_age=86400, samesite="lax", secure=HOSTED)
    return resp


@app.post("/api/logout")
async def logout(request: Request):
    cookie = request.headers.get("cookie", "")
    for part in cookie.split(";"):
        part = part.strip()
        if part.startswith("session="):
            token = part[8:]
            await destroy_session(DATABASE_PATH, token)
            break
    resp = JSONResponse({"ok": True})
    resp.delete_cookie("session")
    return resp


@app.get("/api/session")
async def check_session(request: Request):
    session = await get_session_from_request(DATABASE_PATH, request)
    if not session:
        return JSONResponse({"authenticated": False})
    return JSONResponse({"authenticated": True, "username": session["username"], "is_admin": session["is_admin"]})


# --- Pages ---

DREAMNET_DIR = BASE_DIR / "static" / "dreamnet"


_ai_status_cache: dict = {"at": 0.0, "data": None}


@app.get("/api/ai-status")
async def ai_status():
    """Is the AI connected? Says whether the Featherless key is set and accepted, never the key itself.
    One tiny test request at most every 5 minutes."""
    import time as _time
    from app.studio import DEFAULT_MODEL
    now = _time.time()
    if _ai_status_cache["data"] and now - _ai_status_cache["at"] < 300:
        return _ai_status_cache["data"]
    out = {"key_set": bool(FEATHERLESS_API_KEY), "featherless": "no key", "status": None,
           "model": DEFAULT_MODEL, "detail": ""}
    if FEATHERLESS_API_KEY:
        try:
            r = await http_client.post(f"{FEATHERLESS_API_BASE}/chat/completions",
                                       headers={"Authorization": f"Bearer {FEATHERLESS_API_KEY}"},
                                       json={"model": DEFAULT_MODEL, "max_tokens": 1,
                                             "messages": [{"role": "user", "content": "hi"}]}, timeout=60)
            out["status"] = r.status_code
            if r.status_code == 200:
                out["featherless"] = "ok"
            else:
                out["featherless"] = {401: "key rejected", 403: "not allowed on this plan",
                                      404: "model not found", 429: "busy (plan limit)"}.get(r.status_code, "error")
                try:
                    err = r.json().get("error") or {}
                    out["detail"] = str(err.get("message") or err)[:200] if isinstance(err, dict) else str(err)[:200]
                except Exception:
                    out["detail"] = r.text[:200]
        except Exception as e:
            out["featherless"] = "unreachable"
            out["detail"] = type(e).__name__
    _ai_status_cache.update(at=now, data=out)
    return out


@app.get("/", response_class=HTMLResponse)
async def index(request: Request):
    # Signed in: the app, as before. Signed out: the public homepage.
    if await get_session_from_request(DATABASE_PATH, request):
        return FileResponse(DREAMNET_DIR / "index.html", headers={"Cache-Control": "no-store"})
    return launch.home_page(request)


@app.get("/app", response_class=HTMLResponse)
async def app_page(request: Request):
    # The app itself (sign in, sign up, everything after). Login works exactly as before.
    return FileResponse(DREAMNET_DIR / "index.html")


@app.get("/sw.js")
async def service_worker():
    # Served from the root so the service worker can control the whole site.
    return FileResponse(DREAMNET_DIR / "sw.js", media_type="application/javascript")


@app.get("/proxy", response_class=HTMLResponse)
async def proxy_index(request: Request):
    return templates.TemplateResponse(request=request, name="index.html")


@app.get("/login", response_class=HTMLResponse)
async def login_page(request: Request):
    return templates.TemplateResponse(request=request, name="login.html")


@app.get("/admin", response_class=HTMLResponse)
async def admin_page(request: Request):
    session = await get_session_from_request(DATABASE_PATH, request)
    if not session or not session["is_admin"]:
        return RedirectResponse(url="/login", status_code=302)
    return templates.TemplateResponse(request=request, name="admin.html")


@app.get("/dashboard", response_class=HTMLResponse)
async def dashboard_page(request: Request):
    # No server-side session check — user.js handles auth via /user/api/me
    return templates.TemplateResponse(request=request, name="dashboard.html")


if __name__ == "__main__":
    uvicorn.run("app.main:app", host=os.getenv("HOST", "0.0.0.0"),
        port=int(os.getenv("PORT", "8080")), reload=False)