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
        ("orientation", "Sexual orientation", "", ["Straight", "Gay", "Lesbian", "Bisexual", "Pansexual", "Queer",
                                                   "Asexual", "Questioning"], False),
        ("relationship_status", "Relationship status", "", ["Single", "Dating", "In a relationship", "Engaged",
                                                            "Married", "Separated", "Divorced", "Widowed",
                                                            "It's complicated"], False),
        ("relationship_style", "Relationship style", "", ["Monogamous", "Open relationship", "Polyamorous", "Casual",
                                                          "Friends with benefits", "Swinging", "Long-term only",
                                                          "Exploring"], True),
        ("role", "Dominant or submissive", "", ["Dominant", "Submissive", "Switch", "Vanilla", "Exploring"], False),
        ("pace", "Pace", "", ["Slow burn", "Takes their time", "Fast and intense", "Depends on the night"], False),
        ("love_language", "Love language", "", ["Words", "Touch", "Quality time", "Gifts", "Acts of service"], True),
        ("kinks", "Kinks and interests", "Between consenting adults", [
            "Roleplay", "Dirty talk", "Praise", "Teasing and denial", "Edging", "Power exchange", "Bondage",
            "Blindfolds", "Restraints", "Spanking", "Hair pulling", "Rough play", "Sensual and slow", "Massage",
            "Sensory play", "Toys", "Lingerie", "Uniforms", "Role reversal", "Exhibitionism", "Voyeurism",
            "Public risk", "Foot play", "Marking and biting", "Aftercare"], True),
        ("turn_ons", "Turn-ons", "What gets you going"),
        ("intimacy", "Anything else about intimacy", "Between consenting adults"),
        ("limits", "Hard limits", "What never happens in your stories"),
    ]),
    ("Family", [
        ("pets", "Pets", ""),
    ]),
    ("Goals", [
        ("goals", "Goals", "Open a second shop, buy the beach house outright"),
        ("dreams", "Dreams", ""),
    ]),
]
FIELDS = {f[0]: f[1] for _, fields in SECTIONS for f in fields}
# Kept from earlier versions; the homes and family builders replace them.
FIELDS.update({"home": "Main home", "other_homes": "Other homes", "family": "Parents and siblings",
               "children": "Children"})

# Sections that also keep a list of items, each with a type, name, description and photos.
# photo: the kind of photo it takes (None = no photos); alive: items have an "alive" checkbox.
ITEM_SECTIONS = {
    "Look": {"key": "look", "types": ["Face", "Full body", "Hair", "Outfit", "Other"], "photo": "look",
             "add": "Add another look", "noun": "look"},
    "Wardrobe and jewelry": {"key": "wardrobe", "types": ["Clothing", "Shoes", "Jewelry", "Watch", "Bag",
                                                           "Eyewear", "Accessory"], "photo": "item",
                             "add": "Add another item", "noun": "item"},
    "Body art": {"key": "bodyart", "types": ["Tattoo", "Piercing"], "photo": "tattoo",
                 "add": "Add another tattoo or piercing", "noun": "tattoo or piercing"},
    "Habits": {"key": "habits", "types": ["Drink", "Smoke", "Food", "Vice", "Other"], "photo": "item",
               "add": "Add another", "noun": "habit"},
    "Rides": {"key": "rides", "types": ["Car", "Motorcycle", "Truck", "Boat", "Other"], "photo": "item",
              "add": "Add another ride", "noun": "ride"},
    "Family": {"key": "family", "types": ["Father", "Mother", "Brother", "Sister", "Child", "Grandparent",
                                          "Other"], "photo": None, "alive": True,
               "add": "Add another family member", "noun": "family member"},
}
ITEM_KEYS = {v["key"]: (title, v) for title, v in ITEM_SECTIONS.items()}
MAX_ITEMS = 40
ROOM_IDEAS = ["Living room", "Kitchen", "Main bedroom", "Bathroom", "Home office", "Dining room", "Garage",
              "Walk-in closet", "Guest room", "Gym", "Pool", "Rooftop", "Garden", "Basement"]
MAX_HOMES, MAX_ROOMS, MAX_ROOM_PHOTOS = 8, 30, 6
ADULT_KEYS = {"orientation", "relationship_style", "role", "pace", "kinks", "turn_ons", "intimacy", "limits"}  # checked for minors on save
PHOTO_KINDS = {"home": "Home and rooms", "item": "Things you own", "tattoo": "Tattoo designs", "look": "Looks"}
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


def clean_homes(raw, allowed: set[str]) -> list[dict]:
    """Homes, each with its rooms: [{name, description, rooms: [{name, description, photos: [url]}]}].
    Photos must be ones this life uploaded (``allowed``)."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "[]")
        except json.JSONDecodeError:
            raw = []
    out = []
    for h in (raw or [])[:MAX_HOMES]:
        if not isinstance(h, dict):
            continue
        rooms = []
        for r in (h.get("rooms") or [])[:MAX_ROOMS]:
            if not isinstance(r, dict):
                continue
            pics = [u for u in (r.get("photos") or []) if isinstance(u, str) and u in allowed][:MAX_ROOM_PHOTOS]
            rooms.append({"name": str(r.get("name") or "").strip()[:60] or "Room",
                          "description": str(r.get("description") or "").strip()[:800], "photos": pics})
        out.append({"name": str(h.get("name") or "").strip()[:80] or ("Main home" if not out else "Another home"),
                    "description": str(h.get("description") or "").strip()[:1200], "rooms": rooms})
    return out


def clean_items(raw, allowed: set[str]) -> dict:
    """{section key: [{type, name, description, photos, alive}]}; photos must be this life's uploads."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "{}")
        except json.JSONDecodeError:
            raw = {}
    out = {}
    for key, items in (raw or {}).items() if isinstance(raw, dict) else []:
        if key not in ITEM_KEYS or not isinstance(items, list):
            continue
        spec = ITEM_KEYS[key][1]
        kept = []
        for it in items[:MAX_ITEMS]:
            if not isinstance(it, dict):
                continue
            kind = it.get("type") if it.get("type") in spec["types"] else spec["types"][0]
            pics = [u for u in (it.get("photos") or []) if isinstance(u, str) and u in allowed][:MAX_ROOM_PHOTOS]
            item = {"type": kind, "name": str(it.get("name") or "").strip()[:80],
                    "description": str(it.get("description") or "").strip()[:1000],
                    "photos": pics if spec["photo"] else []}
            if spec.get("alive"):
                item["alive"] = it.get("alive") is not False
            if item["name"] or item["description"] or item["photos"]:
                kept.append(item)
        if kept:
            out[key] = kept
    return out


def items_text(title: str, items: list[dict]) -> str:
    parts = []
    for it in items:
        label = it["type"] + (f" {it['name']}" if it["name"] else "")
        if "alive" in it and not it["alive"]:
            label += " (passed away)"
        parts.append(label + (f": {it['description']}" if it["description"] else ""))
    return "; ".join(parts)


def homes_text(homes: list[dict]) -> str:
    parts = []
    for i, h in enumerate(homes):
        text = ("Main home" if i == 0 else "Other home") + f" ({h['name']})"
        if h["description"]:
            text += f": {h['description']}"
        rooms = [r["name"] + (f" ({r['description']})" if r["description"] else "") for r in h["rooms"]]
        if rooms:
            text += ". Rooms: " + "; ".join(rooms)
        parts.append(text)
    return " | ".join(parts)


def place(data: dict) -> str:
    return ", ".join(data[k] for k in ("area", "city", "region", "country") if data.get(k))


def for_prompt(data: dict, photos: list[dict], username: str, character: bool = False,
               homes: list[dict] | None = None, items: dict | None = None) -> str:
    """A life as the roleplay model reads it: the user's own, or (character=True) a character's."""
    homes, items = homes or [], items or {}
    if not data and not photos and not homes and not items:
        return ""
    lines = []
    for title, fields in SECTIONS:
        got = [f"{f[1]}: {data[f[0]]}" for f in fields if data.get(f[0]) and f[0] not in ("country", "region", "city", "area")]
        if title in ITEM_SECTIONS and items.get(ITEM_SECTIONS[title]["key"]):
            got.append(items_text(title, items[ITEM_SECTIONS[title]["key"]]))
        if title == "Family":
            got += [f"{FIELDS[k]}: {data[k]}" for k in ("family", "children") if data.get(k)]
        if title == "Homes":
            if homes:
                got.append(homes_text(homes))
            else:
                got += [f"{FIELDS[k]}: {data[k]}" for k in ("home", "other_homes") if data.get(k)]
            if place(data):
                got.insert(0, f"Lives in: {place(data)}")
        if got:
            lines.append(f"- {title}: " + "; ".join(got))
    notes = [f"{PHOTO_KINDS[p['kind']]}: {p['note']}" for p in photos
             if p["note"] and not (homes and p["kind"] == "home") and not (items and p["kind"] != "home")]
    if notes:
        lines.append("- From their photos: " + "; ".join(notes))
    if character:
        text = (f"\n{username}'s own life (their real home, work, things, people and routine; use these details "
                f"whenever the story goes there, and never contradict them):\n" + "\n".join(lines) + "\n")
    else:
        text = (f"\n{username}'s own life (the world this story happens in; use these real details of their home, "
                f"work, things, people and routine, and never contradict them):\n" + "\n".join(lines) + "\n")
    if data.get("children") or any(it["type"] == "Child" for it in items.get("family", [])):
        text += (f"{username}'s children are family background only: they are never present in, mentioned during, "
                 "or part of any romantic or intimate scene.\n")
    return text


def daily_location(data: dict, label: str, who: str = "", homes: list[dict] | None = None) -> str:
    """A concrete starting place for a daily-life start, from the life's own details."""
    hint = dict(DAILY).get(label, "")
    whose = f"{who}'s" if who else "Your"
    if hint == "home" and homes:
        h = homes[0]
        return f"{whose} home, {h['name']}" + (f": {h['description'][:180]}" if h["description"] else "")
    if hint == "home" and data.get("home"):
        return f"{whose} home: {data['home'][:200]}"
    if hint == "workplace" and (data.get("workplace") or data.get("job")):
        return f"{whose} work: {(data.get('workplace') or data.get('job'))[:200]}"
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
