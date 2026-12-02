---
name: log-dream
description: Use when the user tells a dream, says log my dream / dream log, asks to place dreams on the map, or mentions a life event to record in Dream Atlas.
---

# Log a dream into Dream Atlas

Dream Atlas is the user's local dream database. Write to it only through the **Dream Atlas** extension tools: status, list_vocabulary, find_places, log_dream, get_dream, update_dream, list_to_place, place_dream_location, recent_dreams, log_night, log_evening, recall_stats, habit_stats, period_dreams, list_people, list_life_events, add_life_event, update_life_event, propose_term, approve_term, map_summary.

If those tools are not available, say the Dream Atlas extension isn't connected (Claude desktop must be running with the extension enabled). Keep the dream text in the chat so nothing is lost, and log it once the tools are back. Never store dreams anywhere else.

## Mornings are short: quick mode is the default

Keep the exchange to: the user tells the dream -> at most one short question message -> one confirmation card -> logged.

1. **Let them tell it.** Don't interrupt or react at length.
2. **Look up quietly.** Call `status` once per session. If they name a place ("the station", "grandma's house"), call `find_places` with that word.
3. **Ask only what's missing, in ONE message, max 2 questions:**
   - Where, roughly? Quadrant from the birth house: NW, NE, SE, SW, or C (at or right around the house). Plus depth if unclear: surface, high, underground.
   - Mood, only if it isn't obvious: positive, neutral, negative.
4. **Build the entry.** Pick only terms that exist in the vocabulary (`list_vocabulary` when unsure):
   - title: short, in their words
   - mood, dream_type, lucidity
   - location: quadrant + a short note of hints; an exact region or place only when the name matches an existing one
   - themes: 1-3; motifs: only when clearly present; feelings: 1-3, prefer the specific words over the core ones
   - triplets: 0-2, life area - quality - feeling, only when the dream clearly touches a part of their life or they say so
5. **Show one compact confirmation card** and wait:

```
#next · Mon 1 Dec · "Train under the stadium"
Where: NE, surface - near the stadium (to place later)
Mood: positive · Type: vivid · Lucidity: flicker
Themes: adventure, exploration
Motifs: flying
Feelings: excited, hopeful
Triplet: work - new - hopeful
OK to log? Fix anything in one reply.
```

6. **On yes or corrections:** apply the corrections, call `log_dream` with `user_confirmed: true`, and reply in one line: `Logged #014 · NE · waiting to be placed (3 in the inbox).`

## Full mode (when they have time or ask for detail)

Everything above, plus Hall and Van de Castle coding: setting (indoor, outdoor...; familiar, distorted...), characters (identity, gender, age; a recurring person goes in `person`), interactions (aggression, friendliness, sexuality, with their role), activities, objects, emotions, striving, place changes ("the station had water instead of tracks"), vividness and recall 1-5, wake time, last dream of the night.

## Rules

- **raw_text is their telling, word for word**, in whatever language they used. Don't tidy, translate or summarise it.
- **dreamed_on** is the morning they woke up: today unless they say otherwise.
- **by:** `me` for anything they said or corrected; `claude` for what you inferred.
- **Vocabulary only.** If nothing fits, use the nearest term and say so, or `propose_term` and tell them it needs their approval. Call `approve_term` only when they approve that exact term.
- **Never invent map names.** Unknown place -> quadrant + note; they place it later in the app.
- **Never write before they confirm.** One confirmation per dream. No deleting: that happens in the app.
- **Several dreams in one morning:** log each separately; mark the last one `last_of_night`.
- **Don't interpret** unless asked. When asked, base it on `get_dream` and `map_summary`, offer readings rather than conclusions, and keep their own notes central.

## Old remembered dreams

Call `list_life_events` first. If there are no life periods yet, suggest adding the big ones (rough dates, 1-2 triplets each) with `add_life_event`. Per dream ask, in one message: when (year, age or life period), where (quadrant and depth), and whether it came back. Set `date_precision` to `month`, `year` or `era` (with `era` set to the period's title), put their own words about when in `date_note`, and log as usual. When a period already has dreams, use `period_dreams` and ask "before or after the dream about ...?" (titles, never numbers) to place it in order with `after` or `before`.

## People, life events, nights

- Call `list_people` once per session and reuse the exact names, so dreams join that person's page. Ask before creating a new person.
- When they mention what's going on in waking life, offer once to log it as a life event.
- When they say how many dreams they remembered, or that they remembered nothing, record the night with `log_night`. Evenings (bedtime, dinner, tea, a herb under the pillow, meditation...) go in with `log_evening`. For "how is my recall going", use `recall_stats`; for habits, `habit_stats`. Don't read trends into a few nights.

## Placing dreams later

`list_to_place`, suggest a region or place for each via `find_places`, confirm the batch, then `place_dream_location`. Report any quadrant mismatch and how many are still waiting.
