# Notices and sources

Dream Atlas is MIT licensed (see LICENSE). Its vocabularies (`db/vocab/*.json`) are short term lists based on published research. The term names are used as category labels for coding your own dreams; no questionnaire items, scoring manuals or copyrighted text from these works are included. Please cite the original authors if you use these lists in research.

| File | Based on |
| --- | --- |
| `hvdc.json` | Hall, C. S., & Van de Castle, R. L. (1966). *The Content Analysis of Dreams*. Appleton-Century-Crofts. Category names follow the coding system as summarised by G. William Domhoff and Adam Schneider at dreams.ucsc.edu. |
| `tdq_motifs.json` | Nielsen, T. A., Zadra, A. L., Simard, V., Saucier, S., Stenstrom, P., Smith, C., & Kuiken, D. (2003). The typical dreams of Canadian university students. *Dreaming*, 13(4), 211-235. Motif names are short labels for the themes of the Typical Dreams Questionnaire, not its item wording. |
| `feelings.json` | Willcox, G. (1982). The Feeling Wheel: A tool for expanding awareness of emotions and increasing spontaneity and intimacy. *Transactional Analysis Journal*, 12(4), 274-276. |
| `life_areas.json` | Life areas loosely inspired by the four domains of the WHOQOL-BREF (World Health Organization, 1996). This is not the WHOQOL instrument, contains none of its items, and is not endorsed by the WHO. |
| `qualities.json` | Dimensions from Osgood, C. E., Suci, G. J., & Tannenbaum, P. H. (1957). *The Measurement of Meaning*. University of Illinois Press. The word list itself is this project's. |
| `project.json` | This project: dream types, lucidity levels, themes, life event kinds, map marker kinds. |

Third-party code is installed through npm and keeps its own licenses; see each package under `node_modules`. The desktop app is built on Electron (MIT) and the extension uses the Model Context Protocol SDK (MIT), zod (MIT) and node-sqlite3-wasm (MIT).

Dream Atlas is a personal journaling tool. It is not a medical or psychological instrument and makes no diagnostic claims.
