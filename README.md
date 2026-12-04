# Dream Atlas

Map the world your dreams take place in, keep a structured dream journal next to it, and see where different kinds of dreams happen.

Dream Atlas is a desktop app (Electron) plus an optional Claude desktop extension. You draw one map of your dream world on a 400 x 400 grid with three depths (surface, high, underground), log dreams in the app or by telling them to Claude, and the map modes colour every cell by the dreams that touched it: mood, themes, lucidity, feelings, quadrants, change over time and the part of waking life that was active.

Everything stays on your computer in one SQLite file. There is no account, no server and no telemetry.

![The 3D view: hills, forests, a town, the river and the sea, with dreams floating over the places they happened](docs/screenshots/3d-terrain.png)

## Screenshots

The screenshots show a made-up demo world (`node app/test/seed-showcase.mjs demo.db`, then File > Open database).

| | |
| --- | --- |
| ![The surface map](docs/screenshots/map.png) | ![The Mood map mode](docs/screenshots/mood.png) |
| **The map.** One 400 x 400 grid with the birth house at the centre, regions, paths, areas and markers. | **Map modes.** Mood colours every cell by the dreams that touched it, here over all time. |
| ![All three layers stacked, with links between them](docs/screenshots/3d-layers.png) | ![The journal with one dream open](docs/screenshots/journal.png) |
| **All layers.** High elevation, surface and underground stacked, with the links between them. | **Journal.** Every dream with filters, recall, and what was tagged by you or by Claude. |
| ![Home: life periods and what changed between them](docs/screenshots/home.png) | ![Habits: what the evenings did to the nights](docs/screenshots/habits.png) |
| **Home.** Your dreams by life period, and what changed between periods. | **Habits.** Evenings compared with what came of the nights. |

## What's in it

- **Map maker.** Infinite canvas with zoom and pan, 90 marker types with doors between depths, painted regions (they may overlap), paths (streets, rivers, railways, bridges, tunnels, sky bridges...), areas (water, meadow, woodland, rock, fog), labels, undo and redo, multi-select, search.
- **3D view.** The three depths stacked as terrain with hills, water, waterfalls, roads, buildings with windows, day and night, and your dreams floating over the places where they happened. Markers, regions, paths, areas and labels can be drawn right there, on whichever layer is under the pointer, and a region can be dragged to a new spot with everything inside it, hills included.
- **Journal.** Write a dream in the morning with only a date, your words, a mood and a rough quadrant; add the rest later: type, lucidity, vividness, themes, motifs, feelings, characters, life area - quality - feeling triplets, places that looked different, sketches. Old remembered dreams can be logged by month, year or life period.
- **Map modes.** Terrain, Mood, Themes, Lucidity, Feelings, Quadrants, Change and Life, with a time range and a life lane timeline under the map.
- **Life and people.** Life periods and events with their own triplets; the people who keep appearing in your dreams, each with the dreams they were in.
- **Habits.** Log the evening before a night (bedtime, dinner, tea, a herb or stone under the pillow, meditation, alcohol, late caffeine, screens) and compare nights with and without each one. Recall statistics for nights with and without a dream.
- **Claude extension (optional).** Tell Claude your dream in a chat; it codes it with the same vocabularies and writes it into the same database, after you confirm. It cannot delete anything.
- **Safety.** The app backs up the database each time it starts (newest 10 kept), and every dream insert, edit and delete is logged.

## The map origin and quadrants

The house you were born in is the origin of the map (cell 200, 200) and is created as the place "Birth house". In the morning a quadrant is enough: NW, NE, SE, SW, or C for at or right around the house. Those dreams wait in a "To place" inbox until you give them an exact region, place or cell. The quadrant you gave is kept, and a mismatch with the final position is flagged.

## Install

### From a release

1. Download the latest `Dream-Atlas-win32-x64.zip` and `dream-atlas.mcpb` from the Releases page.
2. Extract the zip to a local folder and run `Dream Atlas.exe`. It creates its database at `%USERPROFILE%\DreamAtlas\dream-atlas.db` (`~/DreamAtlas` on macOS and Linux). File > Open database switches to another one.
3. Optional: double-click `dream-atlas.mcpb` to install the Claude desktop extension. Keep its data folder the same as the app's, so both use one database.

Keep the database in a folder that OneDrive, Dropbox or Google Drive does not sync: a sync tool copying a database while it is being written can corrupt it. Copy backups to the cloud instead (the `backups` folder next to the database).

### From source

Needs Node.js 22.13 or newer (the built-in `node:sqlite` is used, so there is no native build step).

```
git clone <this repo>
cd dream-atlas
npm run setup          # installs the app and extension dependencies
npm start              # runs the app in development
npm test               # all checks: database, app, extension
npm run build:app      # packages the app for this platform into dist/
npm run build:mcpb     # packs the Claude extension into dist/dream-atlas.mcpb
```

To build for another platform: `npm run build:app -- --platform=darwin --arch=arm64` (or `linux`, `x64`).

## Logging dreams with Claude

With the extension installed, open Claude desktop and tell it a dream. Claude calls the extension's tools to look up places and vocabulary, shows you a short card with what it picked, and logs the dream only after you say yes.

`skill/log-dream/SKILL.md` is a ready-made skill with the logging flow (quick morning mode, full Hall and Van de Castle coding, old dreams, placing dreams later, evening and night check-ins). Add it to Claude as a skill, or paste it into a project's instructions.

The extension has 21 tools and none of them delete dreams or life events: status, list_vocabulary, find_places, log_dream, get_dream, update_dream, list_to_place, place_dream_location, recent_dreams, log_night, log_evening, recall_stats, habit_stats, period_dreams, list_people, list_life_events, add_life_event, update_life_event, propose_term, approve_term, map_summary. Every write needs confirmation (`user_confirmed`), every tag records whether you or Claude chose it, and a refused write leaves the database untouched.

## Old remembered dreams

Each dream has a date precision:

- **day** - the normal case, the morning you woke up.
- **month** - `2004-02`, stored as the whole month.
- **year** - `1998`, stored as the whole year.
- **era** - a life period you entered under Life (for example "Childhood", 1994-2001), stored as that period's span and linked to it.

Old dreams can be marked as recurring (a few times, often, for years). The life lane shows them as faint bars across their span, and time windows count them only when the whole span fits, so they never show up as recent. Within a period, old dreams can be put in the order you remember them.

## Vocabularies and where they come from

| List | Terms | Source |
| --- | --- | --- |
| Settings, characters, interactions, activities, success and fortune, emotions, objects | 79 | Hall & Van de Castle coding system (1966) |
| Motifs | 55 | Typical Dreams Questionnaire (Nielsen et al., 2003), grouped in the app by what the dream is about |
| Feelings | 42 | Willcox Feeling Wheel (1982): 6 core, 36 secondary |
| Life areas | 31 | Inspired by the four WHOQOL-BREF domains, split into everyday areas |
| Qualities | 42 | Osgood's evaluation, potency and activity dimensions; the word list is this project's |
| Dream type, lucidity, themes, life event kind | 23 | This project |
| Map markers (place kinds) | 90 | This project; each linked to its Hall & Van de Castle object class |

Open lists (motifs, feelings, life areas, qualities, themes, place kinds) accept your own terms; research lists stay closed. Terms Claude proposes can't be used until you approve them. See [NOTICE.md](NOTICE.md) for the sources.

## Rules the database enforces

- Only active vocabulary terms can be used.
- Triplets must be exactly life area - quality - feeling, in that order.
- Every tag, location, character and triplet records who assigned it: you or Claude.
- Your dream text is stored as written; every insert, edit and delete of a dream is logged.
- Grid cells must be within 0-399; doors must lead to a different depth; dates must be real dates.

Older databases are upgraded on first start (columns and tables added, nothing lost).

## Folder layout

```
app/            the desktop app: main/ (database API), renderer/ (map, 3D, journal UI), test/
mcp/            the Claude desktop extension (MCP server), with its end-to-end tests
db/             schema.sql (tables, triggers, map-mode views), create.mjs, vocab/*.json
scripts/        init-db, database checks, build scripts
skill/          the Claude skill for logging dreams
```

`mcp/server/store.js` is the shared database core. `npm run sync-core` (run automatically by `npm start`, `npm test` and the builds) copies it with the schema and vocabularies into the app, so the app and the extension always follow the same rules.

## Privacy

Your dreams never leave your computer unless you send them somewhere. The app makes no network requests. The Claude extension runs locally; what you tell Claude in a chat is handled by Claude like any other chat.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT, see [LICENSE](LICENSE).
