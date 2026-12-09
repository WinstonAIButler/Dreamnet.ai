"""
Dreamnet - My Life
The user's own life, built in detail: look, wardrobe, body art, personality,
habits, work, homes, rides, history, lifestyle, love, family and goals. It is
the world the user lives in, so every character meets them inside it, and a
story can start in their daily routine or at a chosen point in their life.
Photos the user uploads (their home, rooms, things they own, tattoo designs)
are kept privately with it. Photos of real people aren't accepted here.
"""
import json

# (key, label, hint). Stored in lives.data as {"key": "value"}.
SECTIONS = [
    ("Look", [
        ("height_build", "Height and build", "5'9\", athletic, broad shoulders"),
        ("face_hair", "Face and hair", "Dark eyes, short fade, trimmed beard"),
        ("skin", "Skin", ""),
        ("style", "Everyday style", "Black tees, gold chain, clean white sneakers"),
    ]),
    ("Wardrobe and jewelry", [
        ("wardrobe", "Wardrobe", "Tailored suits for work, leather jacket on weekends"),
        ("jewelry", "Jewelry and watches", "Cuban link chain, a Rolex Submariner, a signet ring"),
        ("scent", "Signature scent", ""),
    ]),
    ("Body art", [
        ("tattoos", "Tattoos", "Placement, design and what each one means"),
        ("piercings", "Piercings", "Where, and what jewelry"),
        ("ink_plans", "Ink you want next", "A sleeve on the left arm; a lip ring"),
    ]),
    ("Personality", [
        ("temperament", "Temperament", "Calm, quick wit, stubborn"),
        ("values", "What matters most", ""),
        ("quirks", "Quirks", ""),
    ]),
    ("Habits", [
        ("routine", "Daily routine", "Up at 5, gym, coffee, office by 8"),
        ("habits", "Habits", "Reads before bed, bites a pen when thinking"),
        ("vices", "Vices", "Cigars on Fridays, too much espresso"),
    ]),
    ("Work and career", [
        ("job", "Job or business", "Owns a custom motorcycle shop"),
        ("workplace", "Where you work", "A brick garage in the arts district"),
        ("career_path", "Career so far and where it's going", ""),
        ("money", "Money", "Comfortable; or building; or old money"),
    ]),
    ("Homes", [
        ("country", "Country", ""),
        ("region", "State or region", ""),
        ("city", "City", ""),
        ("area", "Area", "City centre, beach, suburbs, countryside, mountains"),
        ("home", "Main home", "A modern loft: concrete floors, black steel windows, rooftop deck"),
        ("other_homes", "Other homes", "A beach house in Tulum"),
    ]),
    ("Rides", [
        ("cars", "Cars", "Matte black Range Rover"),
        ("motorcycles", "Motorcycles", "Harley Street Glide, custom paint"),
    ]),
    ("History", [
        ("origin", "Where you grew up", ""),
        ("backstory", "Backstory", "The moments that made you"),
        ("past_loves", "Past loves", ""),
    ]),
    ("Lifestyle and social", [
        ("lifestyle", "Lifestyle", "Weekend rides, fine dining, travel"),
        ("friends", "Friends and crew", ""),
        ("hangouts", "Places you go", "The cigar lounge on 5th, a rooftop bar, the gym"),
        ("hobbies", "Hobbies", ""),
    ]),
    ("Love and intimacy (18+)", [
        ("orientation", "Sexual orientation", ""),
        ("relationship_status", "Relationship status", "Single; married; it's complicated"),
        ("intimacy", "Intimate preferences", "Between consenting adults"),
        ("limits", "Hard limits", "What never happens in your stories"),
    ]),
    ("Family", [
        ("family", "Parents and siblings", ""),
        ("children", "Children", "Names and ages. Kept as family background only"),
        ("pets", "Pets", ""),
    ]),
    ("Goals", [
        ("goals", "Goals", "Open a second shop, buy the beach house outright"),
        ("dreams", "Dreams", ""),
    ]),
]
FIELDS = {key: label for _, fields in SECTIONS for key, label, _ in fields}
ADULT_KEYS = {"orientation", "intimacy", "limits"}  # checked for minors on save
PHOTO_KINDS = {"home": "Home and rooms", "item": "Things you own", "tattoo": "Tattoo designs"}
MAX_PHOTOS = 60

# Where a story can start inside the user's daily life (label, place hint).
DAILY = [
    ("Morning at home", "home"),
    ("At work", "workplace"),
    ("Out on the bike or in the car", "rides"),
    ("At the gym", ""),
    ("A night out", "hangouts"),
    ("Getting new ink at a tattoo studio", "tattoo"),
    ("Getting a piercing", "piercing"),
    ("Running errands in town", "area"),
]


def clean(raw) -> dict:
    """Known fields only, trimmed; empty ones dropped."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "{}")
        except json.JSONDecodeError:
            raw = {}
    out = {}
    for key, value in (raw or {}).items():
        if key in FIELDS:
            value = str(value or "").strip()[:1500]
            if value:
                out[key] = value
    return out


def clean_photos(raw) -> list[dict]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "[]")
        except json.JSONDecodeError:
            raw = []
    out = []
    for p in raw or []:
        url = str((p or {}).get("url") or "")
        if url.startswith("/portraits/") and p.get("kind") in PHOTO_KINDS:
            out.append({"url": url, "kind": p["kind"], "note": str(p.get("note") or "").strip()[:200]})
    return out[:MAX_PHOTOS]


def place(data: dict) -> str:
    return ", ".join(data[k] for k in ("area", "city", "region", "country") if data.get(k))


def for_prompt(data: dict, photos: list[dict], username: str) -> str:
    """The user's life as the roleplay model reads it."""
    if not data and not photos:
        return ""
    lines = []
    for title, fields in SECTIONS:
        got = [f"{label}: {data[k]}" for k, label, _ in fields if data.get(k) and k not in ("country", "region", "city", "area")]
        if title == "Homes" and place(data):
            got.insert(0, f"Lives in: {place(data)}")
        if got:
            lines.append(f"- {title}: " + "; ".join(got))
    notes = [f"{PHOTO_KINDS[p['kind']]}: {p['note']}" for p in photos if p["note"]]
    if notes:
        lines.append("- From their photos: " + "; ".join(notes))
    text = (f"\n{username}'s own life (the world this story happens in; use these real details of their home, work, "
            f"things, people and routine, and never contradict them):\n" + "\n".join(lines) + "\n")
    if data.get("children"):
        text += (f"{username}'s children are family background only: they are never present in, mentioned during, "
                 "or part of any romantic or intimate scene.\n")
    return text


def daily_location(data: dict, label: str) -> str:
    """A concrete starting place for a daily-life start, from the user's own details."""
    hint = dict(DAILY).get(label, "")
    if hint == "home" and data.get("home"):
        return f"Your home: {data['home'][:200]}"
    if hint == "workplace" and (data.get("workplace") or data.get("job")):
        return f"Your work: {(data.get('workplace') or data.get('job'))[:200]}"
    if hint == "rides" and (data.get("motorcycles") or data.get("cars")):
        return f"On the road: {(data.get('motorcycles') or data.get('cars'))[:200]}"
    if hint == "hangouts" and data.get("hangouts"):
        return data["hangouts"][:200]
    if hint == "tattoo":
        return "A tattoo studio" + (f" in {data['city']}" if data.get("city") else "")
    if hint == "piercing":
        return "A piercing studio" + (f" in {data['city']}" if data.get("city") else "")
    where = place(data)
    return f"{label} ({where})" if where else label
