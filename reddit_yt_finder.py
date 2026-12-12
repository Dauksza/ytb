#!/usr/bin/env python3
"""Find YouTube links posted on Reddit, filtered by a search word.

Uses the free Arctic Shift API (https://arctic-shift.photon-reddit.com) to walk
a subreddit's post history, extracts every YouTube link from post URLs and
selftext, filters posts by your search word, and saves the full deduplicated
list to a JSON file.

Note: Arctic Shift keyword search only works scoped to a subreddit/author and
is often overloaded, so this tool scans the subreddit's posts directly and
matches your search word client-side (title, selftext and URL). This is the
same reliable approach as walking the history with `before` pagination.

Usage examples:
    python reddit_yt_finder.py --subreddit space --search "moon" --max-pages 40
    python reddit_yt_finder.py --subreddit movies,documentaries --search "trailer"
    python reddit_yt_finder.py --subreddit space --max-pages 10 --validate
    python reddit_yt_finder.py            # interactive: asks for inputs

Results are saved to reddit_yt_links_<subreddit>_<search>.json (or
reddit_yt_links_<subreddit>_all.json when no search word is given).
"""

import argparse
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API_BASE = "https://arctic-shift.photon-reddit.com/api/posts/search"
FIELDS = "id,subreddit,author,title,selftext,url,created_utc,score,num_comments"

YT_REGEX = re.compile(
    r"(?:https?://)?(?:www\.|m\.)?(?:youtube\.com/(?:watch\?v=|shorts/|live/|embed/)"
    r"|youtu\.be/)([A-Za-z0-9_-]{11})"
)


def parse_args():
    ap = argparse.ArgumentParser(
        description="Search a subreddit's history for YouTube links and save them to JSON."
    )
    ap.add_argument("--subreddit", help="Subreddit name(s), comma separated (e.g. space or movies,anime)")
    ap.add_argument("--search", help="Search word(s); all words must appear in title, selftext or URL. Omit to keep every post that has a YouTube link.")
    ap.add_argument("--max-pages", type=int, default=40, help="Max pages per subreddit (100 posts/page, default 40)")
    ap.add_argument("--after", help="Only posts created after this date, YYYY-MM-DD")
    ap.add_argument("--before", help="Only posts created before this date, YYYY-MM-DD")
    ap.add_argument("--delay", type=float, default=4.0, help="Seconds to wait between pages (default 4)")
    ap.add_argument("--validate", action="store_true", help="Check each video via YouTube oEmbed and keep only playable ones (adds titles/authors/thumbnails)")
    ap.add_argument("--workers", type=int, default=8, help="Parallel workers for --validate (default 8)")
    ap.add_argument("--output", help="Output JSON file name (default: auto)")
    ap.add_argument("--resume", action="store_true", help="Resume from the checkpoint file instead of starting over")
    return ap.parse_args()


def date_to_ts(value):
    try:
        return int(dt.datetime.strptime(value, "%Y-%m-%d").replace(tzinfo=dt.timezone.utc).timestamp())
    except ValueError:
        sys.exit(f"Invalid date '{value}', expected YYYY-MM-DD")


def fetch_posts(params, tries=6):
    url = f"{API_BASE}?{urllib.parse.urlencode(params)}"
    for attempt in range(1, tries + 1):
        req = urllib.request.Request(url, headers={"User-Agent": "reddit-yt-finder/1.0"})
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
            data = payload.get("data")
            if data is not None:
                return data
            print(f"  API returned no data: {payload.get('error')}")
            return None
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", errors="ignore")[:200]
            wait = min(10 * attempt, 60)
            print(f"  HTTP {e.code} (attempt {attempt}/{tries}): {body} — waiting {wait}s...")
            time.sleep(wait)
        except Exception as e:
            wait = min(10 * attempt, 60)
            print(f"  Network error (attempt {attempt}/{tries}): {e} — waiting {wait}s...")
            time.sleep(wait)
    return None


def post_matches(post, terms):
    if not terms:
        return True
    blob = f"{post.get('title', '')} {post.get('selftext', '')} {post.get('url', '')}".lower()
    return all(t in blob for t in terms)


def extract_links(post, terms):
    if not post_matches(post, terms):
        return None
    blob = f"{post.get('url', '')} {post.get('selftext', '')}"
    ids = YT_REGEX.findall(blob)
    if not ids:
        return None
    post_id = post.get("id", "")
    return {
        "video_id": ids[0],
        "youtube_url": f"https://www.youtube.com/watch?v={ids[0]}",
        "all_youtube_ids_in_post": sorted(set(ids)),
        "reddit_title": (post.get("title") or "").strip(),
        "reddit_permalink": f"https://www.reddit.com/comments/{post_id}",
        "subreddit": post.get("subreddit"),
        "reddit_author": post.get("author"),
        "reddit_score": post.get("score"),
        "reddit_num_comments": post.get("num_comments"),
        "created_utc": post.get("created_utc"),
        "created_iso": dt.datetime.fromtimestamp(
            post["created_utc"], tz=dt.timezone.utc
        ).isoformat() if post.get("created_utc") else None,
    }


def scan_subreddit(subreddit, terms, max_pages, after_ts, before_ts, delay, cache_file, resume):
    found = {}
    before = before_ts

    if resume and os.path.exists(cache_file):
        try:
            with open(cache_file, "r", encoding="utf-8") as cf:
                saved = json.load(cf)
            if saved.get("subreddit") == subreddit and saved.get("terms") == terms:
                found = saved.get("found", {})
                before = saved.get("cursor", before)
                print(f"Resumed with {len(found)} links (continuing before cursor {before})...")
            else:
                print("Checkpoint was made for a different search, starting fresh.")
        except Exception:
            print("Could not read checkpoint, starting fresh.")

    for page in range(1, max_pages + 1):
        params = {"subreddit": subreddit, "limit": 100, "sort": "desc", "fields": FIELDS}
        if after_ts:
            params["after"] = after_ts
        if before:
            params["before"] = int(before)

        posts = fetch_posts(params)
        if not posts:
            print(f"  Stopping after page {page} ({len(found)} links collected).")
            break

        new_links = 0
        for p in posts:
            record = extract_links(p, terms)
            if record and record["video_id"] not in found:
                found[record["video_id"]] = record
                new_links += 1

        oldest = posts[-1].get("created_utc")
        print(f"  [{subreddit}] page {page}: {len(posts)} posts scanned, +{new_links} new links ({len(found)} total)")

        if oldest is None or oldest == before:
            break
        before = oldest

        with open(cache_file, "w", encoding="utf-8") as cf:
            json.dump({"subreddit": subreddit, "terms": terms, "cursor": before, "found": found}, cf)

        time.sleep(delay)

    return list(found.values())


def check_oembed(item):
    oembed = (
        "https://www.youtube.com/oembed?url="
        + urllib.parse.quote(item["youtube_url"], safe="")
        + "&format=json"
    )
    req = urllib.request.Request(oembed, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            meta = json.loads(resp.read().decode("utf-8"))
        item["youtube_title"] = meta.get("title", "").strip()
        item["youtube_author"] = meta.get("author_name", "").strip()
        item["thumbnail_url"] = meta.get("thumbnail_url", f"https://i.ytimg.com/vi/{item['video_id']}/hqdefault.jpg")
        return item
    except Exception:
        return None


def validate_videos(records, workers):
    from concurrent.futures import ThreadPoolExecutor, as_completed

    active = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(check_oembed, r): r["video_id"] for r in records}
        for i, future in enumerate(as_completed(futures), 1):
            result = future.result()
            if result is not None:
                active.append(result)
            if i % 25 == 0 or i == len(records):
                print(f"  validated {i}/{len(records)} ({len(active)} still playable)")
    active.sort(key=lambda x: x.get("created_utc") or 0, reverse=True)
    return active


def build_output_name(subreddits, terms, args):
    if args.output:
        return args.output
    base = "_".join(subreddits)
    suffix = "_".join(terms).replace(" ", "_") if terms else "all"
    return f"reddit_yt_links_{base}_{suffix}.json"


def main():
    args = parse_args()

    subreddit_input = args.subreddit
    if not subreddit_input:
        subreddit_input = input("Subreddit(s) to search (comma separated, e.g. space): ").strip()
    if not subreddit_input:
        sys.exit("No subreddit given.")
    subreddits = [s.strip().lstrip("r/") for s in subreddit_input.split(",") if s.strip()]

    search_input = args.search
    if search_input is None and sys.stdin.isatty():
        search_input = input("Search word(s) (leave empty to keep ALL posts with YouTube links): ").strip()
    search_input = (search_input or "").strip()
    terms = [t.lower() for t in search_input.split() if t]

    after_ts = date_to_ts(args.after) if args.after else None
    before_ts = date_to_ts(args.before) if args.before else None

    all_records = {}
    for sub in subreddits:
        cache_file = f"ytfinder_cache_{sub}.json"
        print(f"\nScanning r/{sub} ({max(1, args.max_pages)} pages max, "
              f"search: {' '.join(terms) if terms else 'any'})...")
        records = scan_subreddit(sub, terms, args.max_pages, after_ts, before_ts, args.delay, cache_file, args.resume)
        for r in records:
            all_records.setdefault(r["video_id"], r)

    records = sorted(all_records.values(), key=lambda x: x.get("created_utc") or 0, reverse=True)
    print(f"\nFound {len(records)} unique YouTube links in {len(subreddits)} subreddit(s).")

    if args.validate and records:
        print("Validating videos via YouTube oEmbed...")
        records = validate_videos(records, args.workers)
        print(f"{len(records)} videos are still playable.")

    out_path = build_output_name(subreddits, terms, args)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(
            {
                "search_terms": " ".join(terms) if terms else None,
                "subreddits": subreddits,
                "generated_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
                "count": len(records),
                "links": records,
            },
            f,
            indent=2,
            ensure_ascii=False,
        )
    print(f"Saved {len(records)} links to {out_path}")


if __name__ == "__main__":
    main()
