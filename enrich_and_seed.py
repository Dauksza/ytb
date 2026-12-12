import json
import re
import time
import urllib.request

OLLAMA_URL = "http://127.0.0.1:11434/api/generate"
OLLAMA_MODEL = "qwen2.5:7b"
INPUT_JSON = "unified_catalog.json"
OUTPUT_SQL = "seed.sql"

CATEGORY_MAP = {
    "non-explicit films": "non-explicit-films",
    "documentaries": "documentaries",
    "artwork": "artwork",
    "fashion": "fashion",
    "instructional videos": "instructional-videos",
}


def slugify(text, max_len=64):
    text = text.lower().strip()
    text = re.sub(r"[^a-z0-9\s-]", "", text)
    text = re.sub(r"[\s_-]+", "-", text).strip("-")
    return (text[:max_len].rstrip("-")) or "item"


def sql_escape(val):
    if val is None:
        return "NULL"
    return "'" + str(val).replace("'", "''") + "'"


def generate_summary(title, category, author):
    prompt = (
        f"Write a concise, objective, 2-sentence editorial catalog description (max 38 words) "
        f"for a curated {category} video titled '{title}' by '{author}'. "
        f"Focus on artistic, documentary, educational, or visual context. "
        f"Do not use hype, emojis, or explicit slang. Output only the 2 sentences."
    )
    payload = json.dumps({
        "model": OLLAMA_MODEL,
        "prompt": prompt,
        "stream": False,
        "options": {"temperature": 0.3, "num_predict": 90},
    }).encode("utf-8")

    req = urllib.request.Request(
        OLLAMA_URL,
        data=payload,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            summary = (data.get("response") or "").strip().replace("\n", " ")
            if summary:
                return summary
    except Exception:
        pass

    return (
        f"Curated {category.replace('-', ' ')} entry featuring {title} from {author}. "
        f"Indexed and verified for educational, artistic, and reference discovery."
    )


def main():
    with open(INPUT_JSON, "r", encoding="utf-8") as f:
        records = json.load(f)

    now_ts = int(time.time())
    seen_ids = set()
    seen_slugs = set()
    sql_lines = ["-- Add new catalog entries only; preserve existing records."]

    for idx, item in enumerate(records):
        vid = (item.get("video_id") or "").strip()
        if not vid or vid in seen_ids:
            continue
        seen_ids.add(vid)

        title = (item.get("youtube_title") or item.get("title") or vid).strip()
        raw_cat = (item.get("category") or "artwork").strip().lower()
        cat_slug = CATEGORY_MAP.get(raw_cat, "artwork")

        author_name = (item.get("author_name") or "Independent Creator").strip()
        author_handle = slugify(author_name, max_len=40)
        author_url = (item.get("author_url") or "").strip()
        youtube_url = item.get("youtube_url") or f"https://www.youtube.com/watch?v={vid}"
        thumb = item.get("thumbnail_url") or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"

        base_slug = f"{slugify(title, max_len=52)}-{vid.lower()}"
        slug = base_slug
        counter = 2
        while slug in seen_slugs:
            slug = f"{base_slug}-{counter}"
            counter += 1
        seen_slugs.add(slug)

        summary = generate_summary(title, cat_slug, author_name)
        created_at = now_ts - (idx * 60)

        stmt = (
            "INSERT OR IGNORE INTO videos "
            "(video_id, slug, youtube_url, title, category, sub_collection, author_name, author_handle, author_url, thumbnail_url, curator_summary, embeddable, status, created_at, verified_at) "
            f"VALUES ({sql_escape(vid)}, {sql_escape(slug)}, {sql_escape(youtube_url)}, {sql_escape(title)}, "
            f"{sql_escape(cat_slug)}, NULL, {sql_escape(author_name)}, {sql_escape(author_handle)}, "
            f"{sql_escape(author_url)}, {sql_escape(thumb)}, {sql_escape(summary)}, 1, 'active', {created_at}, {now_ts});"
        )
        sql_lines.append(stmt)
        if (idx + 1) % 10 == 0:
            print(f"Processed {idx + 1}/{len(records)} records...")

    with open(OUTPUT_SQL, "w", encoding="utf-8") as out:
        out.write("\n".join(sql_lines))

    print(f"Generated {OUTPUT_SQL} with {len(seen_ids)} unique records.")


if __name__ == "__main__":
    main()
