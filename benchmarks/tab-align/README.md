# Tab Alignment Benchmark & Regression Suite

Ce dossier permet de valider automatiquement le pipeline d'alignement audio/Guitar Pro (`TabBeatGrid` → `TabAudioFeatures` → `TabScoreFeatures` → `TabAlignDtw`) sur un corpus de morceaux réels afin :
1. d'**éviter toute régression** lors d'un ajustement d'algorithme ;
2. de **produire des métriques quantitatives reproductibles** (médiane, P95, % ≤ 35 / 75 / 150 ms) pour l'article WAC 2027 ([FOR_WAC_PAPER.md](../../FOR_WAC_PAPER.md)).

## Structure

- `manifest.json` *(suivi dans Git)* : liste des morceaux, catégories de difficulté et repères de vérité terrain (*landmarks*).
- `baseline.json` *(suivi dans Git)* : scores de référence pour détecter les régressions.
- `media/<song-id>/` *(ignoré par Git via `.gitignore`)* : fichiers audio locaux sous copyright + grilles Beat This! exportées.

## Ajouter ou activer un morceau (3 étapes, ~2 min)

1. **Déposer les fichiers locaux** dans `benchmarks/tab-align/media/<song-id>/` :
   - Les stems séparés : `drums.wav`, `bass.wav`, `other.wav` (ou `guitar.wav`) — ou à défaut un fichier `mix.wav` / `mix.mp3` / `mix.m4a` (décodé automatiquement via `afconvert` sur macOS ou `ffmpeg`).
   - La grille Beat This! : `grid.json` (obtenue directement dans Fretwork via **Options → Exporter JSON**).
   - Le fichier `.gp` / `.gp3` / `.gp4` / `.gp5` / `.gpx` (soit dans `media/<song-id>/score.gp*`, soit référencé via `scorePath` dans `manifest.json`).

2. **Relever 6 à 10 mesures repères** dans Studio et les ajouter dans `manifest.json` :
   ```json
   "landmarks": [
     { "bar": 2, "occ": 0, "sec": 0.42, "label": "Début riff" },
     { "bar": 10, "occ": 0, "sec": 17.80, "label": "Couplet 1" },
     { "bar": 26, "occ": 0, "sec": 53.10, "label": "Refrain 1" },
     { "bar": 73, "occ": 0, "sec": 188.58, "label": "Break" }
   ]
   ```
   - `bar` : numéro de mesure (1-indexé, tel qu'affiché sur la tablature).
   - `occ` : occurrence de la mesure en cas de reprise (`0` = 1er passage, `1` = 2e passage).
   - `sec` : instant exact du temps 1 de cette mesure dans Studio (en secondes).

3. **Lancer l'évaluation** :
   ```bash
   # Évaluer tout le corpus
   npm run eval:tab-align

   # Détailler l'erreur mesure par mesure sur un morceau précis
   npm run eval:tab-align -- --song stones-miss-you --verbose

   # Enregistrer la baseline de non-régression
   npm run eval:tab-align -- --update-baseline

   # Exporter le tableau Markdown pour FOR_WAC_PAPER.md
   npm run eval:tab-align -- --markdown
   ```

## Diversité recommandée pour le corpus WAC 2027 (10–12 morceaux)

Pour couvrir les cas réels de la pratique guitare :
- Intro active où Beat This! démarre tard + groove répétitif (*Miss You*)
- Changements de tempo majeurs + breaks vocaux (*Killing In The Name*)
- Tab communautaire sans basse + *double-time* sur couplet calme (*U2 – One*)
- Mesure ternaire / impaire (`6/8`, `3/4` ou `7/8`)
- Reprises avec boîtes `1.` / `2.` et *D.S. al Coda*
- Guitare acoustique seule (sans batterie ni basse)
- Silence d'intro de 3–5 s ou décompte
- Enregistrement live ou tempo fluctuant (*rubato*)
