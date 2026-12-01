# Prototype d’alignement audio et tablature Guitar Pro dans Studio

Proposition du 30 novembre 2026, branche `tabAlign`, créée depuis `main` au commit `2dc9b99`.

Statut TA0 — analyse et spécification rédigées. Les étapes TA1 à TA7 restent à implémenter.

Le [document fourni](docs/tab-align/sp_cification_technique_audio_to_guitarpro_nam_a2_wam.md) est conservé intégralement. Les décisions ci-dessous adaptent ses pistes à l’architecture actuelle de Fretwork.

## 1. Résultat recherché

Dans Studio, importer un morceau, séparer ses instruments, puis charger sa tablature Guitar Pro. L’application affiche les pistes choisies et calcule une correspondance entre les positions musicales de la partition et les secondes du morceau. Play anime un curseur et met en surbrillance les éléments musicaux actifs. Un clic dans la partition rejoint le passage correspondant dans le lecteur multipiste.

Premier cas utilisateur proposé — une version précisément identifiée de **Miss You**, avec une tablature contenant basse et batterie qui décrit cette même version. Un extrait continu de 30 à 60 secondes sert au premier alignement automatique. Le morceau entier vient après validation de cet extrait.

La durée limitée facilite l’écoute des résultats et reste compatible avec le banc Beat This! actuel, limité à 120 secondes d’analyse. L’analyse intégrale nécessite une étape explicite de traitement par fenêtres et de qualification des raccords.

## 2. État du projet et réutilisation

| Élément | État constaté | Utilisation proposée |
|---|---|---|
| `projects/StudioPlayer.js` | Transport commun, position, Play/Pause/Stop/Seek, boucle, bascule projet/préécoute | Source de temps de la tablature |
| `projects/ProjectPlayer.js` | Pistes démarrant sur la même horloge Web Audio, mix et inserts | Lecture des stems existants |
| `projects/StudioSeparation.js` | Stems munis d’un rôle, identifiant et source audio | Sélection explicite des sources basse/batterie |
| `projects/ProjectTimeline.js`, `ui/LoopAnchors.js` | Timeline et commandes A/B communes | Relier les mesures sélectionnées aux bornes existantes |
| `projects/tempo/BeatThisClient.js` et Worker associé | Inférence, annulation, progression, cache et contrôle numérique GPU | Réutiliser le moteur avec un adaptateur pour les stems |
| `projects/tempo/TempoProposal.js` | Beats/downbeats, interprétation ×2/÷2 et plage | Proposition de grille à contrôler |
| `TEMPO_MAP_SPECIFICATION.md` | T1/T2 disponibles dans un banc, T3–T5 encore ouvertes | Séparer la carte d’alignement expérimentale de l’application du tempo au projet |
| alphaTab | Dépendance à introduire et qualifier | Lecture GP, rendu, sélection des pistes, curseur externe |

Chemins de la table relatifs à `examples/wam/`.

La carte actuellement produite par Beat This! est une **proposition dans un banc isolé**. L’application d’une carte variable au métronome et à la grille Studio reste à réaliser. Le prototype peut utiliser une carte locale de synchronisation de partition tout en poursuivant la lecture des stems sur leur temps audio d’origine.

L’accès expérimental proposé est `http://localhost:3001/rack/?tabAlign=1`, puis Studio. Cette URL est un contrat de prototype à implémenter. Le paramètre expose « Charger une tablature » et le panneau associé.

## 3. Parcours utilisateur proposé

1. Ouvrir ou créer un projet Studio, importer le fichier audio de Miss You.
2. Séparer avec Demucs 4 pistes, suffisant pour obtenir basse et batterie. Le modèle 6 pistes devient un second cas de validation.
3. Attendre la fin de la séparation, ou utiliser un résultat arrêté dont la plage audio disponible couvre entièrement l’extrait choisi.
4. Cliquer **Charger une tablature**, choisir un fichier GP local.
5. Voir la partition et la liste des pistes GP. Cocher les pistes à afficher, avec basse et batterie proposées lorsqu’elles sont identifiables.
6. Choisir une plage audio de 30–60 secondes et les mesures correspondantes de la partition. Cette correspondance initiale réduit les ambiguïtés d’un groove répétitif.
7. Vérifier les associations « Basse GP → stem basse » et « Batterie GP → stem batterie », puis lancer automatiquement l’analyse si les deux associations sont certaines. Sinon le dialogue attend leur confirmation.
8. Suivre les étapes « préparation audio », « détection des temps », « extraction basse/batterie », « alignement » et « prêt / à vérifier », avec annulation.
9. Écouter le passage avec Play. Afficher/masquer les pistes GP pendant la lecture. Les mute/solo des stems restent pilotés par le mixeur Studio.
10. Corriger si nécessaire le premier temps, un décalage global ou un repère local, puis rejouer et exporter le résultat JSON.

La visibilité d’une portée et le mute d’un stem sont deux commandes distinctes. Une piste GP peut être visible lorsque le stem correspondant est coupé pour jouer par-dessus.

### Présentation compacte

Une action « Tablature » dans l’en-tête Studio ouvre un panneau repliable à côté ou sous la timeline selon la largeur. Une vue agrandie de la partition conserve la barre de transport Studio. Les pistes audio restent accessibles.

Le panneau affiche le nom du fichier, les pistes visibles, le bouton Aligner/Recalculer et l’état courant. Associations des pistes, corrections, métriques et export JSON sont regroupés dans « Alignement ». La partition dispose de son propre défilement avec suivi du curseur, zoom et choix tablature/portée lorsque pertinent. La batterie utilise une notation de percussion.

## 4. Adaptations du document fourni

Les écarts suivants doivent être résolus avant la première intégration.

- Le projet utilise principalement des modules JavaScript ES et une distribution statique copiée depuis les sources. La proposition conserve cette organisation avec `examples/wam/projects/tab-align/`.
- Le lecteur multipiste, son mixeur, son horloge et la boucle sont déjà présents. Un adaptateur alphaTab réutilise `StudioPlayer`.
- Le prétraitement Beat This! existant utilise **22 050 Hz, FFT 1024, hop 441, 128 bandes Mel**, avec paramètres et correctifs vérifiés. La FFT 2048 et le simple post-traitement du document fourni divergent du contrat qualifié. Le prototype réutilise ce contrat.
- Le document suggère alphaTab `^1.4.0`. La synchronisation externe documentée et `updateSyncPoints()` sont introduites en **1.6**. TA1 doit épingler une version stable compatible et vérifier son API réelle. [Référence officielle](https://alphatab.net/docs/releases/release1_6)
- Les exemples d’injection de points du fichier fourni demandent une validation contre les types de cette version, notamment position dans la mesure et occurrence des reprises. Les points internes de Fretwork passent par un adaptateur testé.
- Le scénario demandé combine basse et batterie. Les caractéristiques de hauteur concernent la basse. La batterie apporte des attaques rythmiques et des catégories de percussion.
- Le changement de vitesse avec conservation de hauteur sera traité après le transport à vitesse 1. Le moteur Studio doit alors exposer une position source cohérente pour toutes ses pistes et le curseur.
- L’objectif ±35 ms du document fourni reste une cible expérimentale à mesurer sur des repères indépendants. Une tablature approximative peut nécessiter des corrections musicales.

## 5. Synchronisation avec alphaTab

Le mode externe documenté utilise `EnabledExternalMedia`, un `IExternalMediaHandler` et les notifications de position à `api.player.output.updatePosition()`. L’adaptateur traduit Play/Pause/Seek vers Studio et reçoit sa position. À vitesse 1, secondes audio → millisecondes alphaTab. La conversion aux autres vitesses devra être qualifiée avec la version épinglée. [Synchronisation officielle](https://alphatab.net/docs/guides/audio-video-sync/)

Un seul abonnement de suivi visuel lit la position Studio. Le passage d’une boucle remet immédiatement le curseur à sa position musicale correspondante. Les commandes réciproques sont protégées contre les boucles de notification. Pause, attente de données, changement de projet et destruction du panneau arrêtent les mises à jour appropriées. L’animation reste un affichage de l’horloge audio.

Les pistes GP visibles passent par `renderTracks()`. Le changement d’affichage conserve la partition, la carte et la position de lecture. La liste affiche nom, famille d’instrument et accordage lorsqu’il existe. Une liste vide produit un panneau sans portée, toujours réactivable. [Sélection des pistes](https://alphatab.net/docs/reference/api/rendertracks/)

Le curseur et la surbrillance des éléments du temps joué utilisent les capacités d’alphaTab. Le mode de rendu choisi doit être vérifié visuellement pour obtenir les notes en surbrillance. Le suivi de toutes les voix peut exploiter `activeBeatsChanged`. [Surbrillance](https://alphatab.net/docs/reference/settings/player/enableelementhighlighting/), [temps actifs](https://alphatab.net/docs/reference/api/activebeatschanged/)

Les points de synchronisation relient une position de partition à un temps audio. L’actualisation de ces points doit reconstruire la correspondance interne avant reprise de lecture. [Points de synchronisation](https://docs.alphatab.net/docs/features/play-sync/sync-points-at-runtime)

Le résultat sonore provient du transport Studio. Le chargement d’un fichier GP contenant une piste audio embarquée doit sélectionner explicitement l’audio Studio. Les chemins de monitoring et les effets du guitariste respectent le contrat de routage existant.

## 6. Calcul de l’alignement proposé

Les choix algorithmiques de cette section sont des hypothèses à comparer sur les fichiers de test.

### 6.1 Horloge et sélection audio

Les stems sont référencés par identifiant, rôle, version/hash, fréquence et intervalle disponible. Les éléments source conservent l’origine temporelle du projet.

Préparer une copie bornée de l’extrait pour les Workers, avec son offset exact en secondes. Les tableaux de lecture restent valides après transfert. Rééchantillonner uniquement les copies d’analyse selon le contrat du moteur.

Analyser les données source indépendamment des faders, mute et solo du mixeur. Construire un signal de référence batterie+basse avec pondérations documentées et prévention de saturation pour Beat This!. Comparer batterie seule et mix original lors de la qualification, car le comportement du modèle sur stems peut différer de celui sur un mix musical.

### 6.2 Première carte de temps

Récupérer beats et downbeats, conserver les sorties brutes et les corrections utilisateur séparément. Ajouter l’offset d’extrait une seule fois pour obtenir le temps projet.

Une première correspondance peut être construite entre une mesure GP choisie et le premier downbeat confirmé. Elle sert de référence de comparaison au calcul basse+batterie. Détecter les facteurs de tempo ×2/÷2 et les erreurs de premier temps avant de raffiner les attaques.

### 6.3 Partition jouée

Extraire l’ordre réel d’exécution des mesures en utilisant les mécanismes de lecture d’alphaTab. Conserver pour chaque occurrence sa mesure source, sa position en ticks et ses voix. Couvrir reprises et fins alternatives dans les fixtures.

Pour les sauts, anacrouses, mesures composées et partitions dont la structure diffère de l’enregistrement, produire un diagnostic ou demander un repère utilisateur. Chaque occurrence possède son propre temps audio.

### 6.4 Caractéristiques complémentaires

Pour la basse, extraire chroma, registre grave et enveloppe d’attaques, synchronisés aux temps et sous-divisions. Comparer avec les hauteurs jouées et attaques GP, en tenant compte de l’accordage, des liaisons, du silence et des transpositions.

Pour la batterie, comparer attaques globales et bandes graves/aiguës avec les événements GP de grosse caisse, caisse claire et charleston. Les pistes GP de percussion demandent une lecture de leur mapping spécifique.

Commencer par FFT/chroma et attaques. Basic Pitch reste une expérience ultérieure si ces caractéristiques s’avèrent insuffisantes. L’ajout d’un modèle impose sa propre qualification sur basse réelle.

### 6.5 Alignement grossier puis raffinement

1. Chercher le passage GP dans l’extrait audio par Subsequence DTW sur les mesures, avec coût combinant basse et batterie.
2. Favoriser les correspondances cohérentes dans la durée avec pénalités et bande de recherche. Conserver plusieurs candidats lorsque le groove se répète.
3. Raffiner aux temps et sous-divisions entre les mesures retenues pour suivre les variations internes. Un point par mesure peut manquer une syncope ou une variation locale.
4. Transformer le chemin DTW en points strictement croissants et inversibles. Les répétitions horizontales/verticales de DTW demandent une résolution explicite, car elles peuvent produire plusieurs notes au même temps.
5. Exposer une qualité locale, l’écart entre candidats et les passages ambigus. Un coût de similarité normalisé est un indicateur algorithmique, à distinguer d’une probabilité calibrée.
6. Permettre une correction de mesure/occurrence et un repère local verrouillé, puis recalculer l’intervalle concerné.

Des couplets au groove identique peuvent partager la même basse et batterie. Un alignement automatique peut rester ambigu même avec les deux stems. L’extrait GP présélectionné et quelques repères structurels sont donc des contrôles du prototype.

## 7. Données et cohérence

Conserver une représentation indépendante des objets alphaTab, versionnée et exportable.

| Donnée | Contenu |
|---|---|
| Source | Projet, identifiants/versions des stems, durée, fréquence, début/fin d’extrait |
| Partition | Nom et hash du GP, version du parseur, pistes visibles, associations basse/batterie |
| Grille | Beats/downbeats bruts en secondes, paramètres Beat This!, corrections |
| Ordre joué | Mesure source, occurrence, tick musical pour chaque passage |
| Carte | Points tick/occurrence → seconde audio, qualité locale, segments non alignés |
| Corrections | Décalage global, repères manuels verrouillés et provenance |
| Reproductibilité | Versions d’algorithme, paramètres, backends, temps par étape |

Utiliser les secondes dans le domaine Studio et convertir aux millisecondes uniquement dans l’adaptateur alphaTab. Une recherche musicale inclut toujours l’occurrence.

TA1–TA5 utilisent une session RAM et un export/import JSON lié aux hashes. La publication du GP et de la carte avec Save project est une étape Rails dédiée, avec droits, quotas, téléchargement autorisé et contrôle de version. Une exportation JSON référence les fichiers source, qui devront être rechargés lors d’un nouvel essai.

Tout changement de GP, de source audio, de plage ou d’association invalide le résultat concerné. Une réponse de Worker périmée est ignorée. Échec et annulation conservent la dernière carte valide et le projet. Les zones hors plage validée ont un état explicite, avec arrêt du suivi ou extrapolation visiblement signalée.

## 8. Découpage des tâches

| Tâche | Statut | Livraison et vérification |
|---|---|---|
| TA0 | DONE — documentaire | Document original ajouté, analyse du projet, protocole et décisions |
| TA1 | TODO — premier test utilisable | Bouton expérimental Studio, import GP local, rendu alphaTab, sélection des pistes, responsive, fichier invalide et remplacement du GP |
| TA2 | TODO | Liaison transport externe à vitesse 1, deux repères manuels de contrôle, curseur, surbrillance, clic→seek, Play/Pause/Stop/A/B et fermeture du panneau |
| TA3 | TODO | Adaptateur des stems vers Beat This!, préécoute de grille, basse/batterie et offsets d’extrait, progression/annulation |
| TA4 | TODO | Caractéristiques GP/audio et DTW grossier, ordre joué/reprises, passages ambigus et corrections |
| TA5 | TODO — démonstration cible | Raffinement intramesure, combinaison basse+batterie, recalcul, export/import JSON, validation Miss You 30–60 s |
| TA6 | TODO | Morceau entier, traitement borné par fenêtres, persistance Rails, partage et reprise de projet |
| TA7 | TODO | Carte de tempo commune avec T3–T5 du chantier tempo, métronome, grille, puis vitesse avec conservation de hauteur |

TA1 puis TA2 permettent d’essayer rapidement le lecteur GP synchronisé manuellement. TA3 à TA5 apportent l’alignement automatique demandé. Les deux repères manuels de TA2 sont aussi un moyen de distinguer un défaut du suivi visuel d’une erreur du calcul d’alignement.

Chaque tâche logicielle comprend des tests unitaires de son contrat et un essai dans le navigateur avant proposition à l’utilisateur.

## 9. Protocole Miss You et critères de réussite

### Fichiers et préparation

Au début de l’implémentation, disposer du fichier audio et du GP correspondant sur la machine de test. Leur contenu exact reste à qualifier. Noter version studio/live/remaster, durée, fréquence, hash, éventuel silence initial, modèle de séparation et identification des pistes GP basse/batterie.

Choisir 30–60 s contenant au moins un changement identifiable ou une transition. Fixer 8 à 12 repères d’écoute manuels, répartis dans la plage, dont plusieurs gardés hors des points utilisés pour la correction. Pour le morceau entier, répéter ces annotations dans l’intro, les sections principales et la fin.

### Essais

- Fixture musicale synthétique libre avec GP, notes et temps connus, puis variantes décalées, tempo fluctuant, intro silencieuse, reprise et faux downbeat.
- Miss You avec audio original et GP, suivi manuel TA2.
- Même extrait avec grille Beat This! seule, puis basse seule, puis basse+batterie. Comparer les erreurs sur les mêmes repères indépendants.
- Demucs 4 stems puis BS Roformer 6 stems, en documentant le modèle et les artefacts audibles.
- Mute/solo, pistes masquées, seeks, boucle A/B, Pause/Stop/reprise, changement de projet et calcul annulé.
- JSON réimporté avec fichiers identiques, puis sources différentes pour vérifier le rejet du résultat périmé.

### Mesures

Pour l’alignement, rapporter erreur temporelle absolue médiane, P95, maximum et pourcentage des repères à ±35/±75/±150 ms. Documenter l’incertitude de l’annotation humaine. L’objectif initial proposé est une médiane ≤75 ms et un P95 ≤150 ms sur l’extrait qualifié, avec les passages ambigus identifiés. Les résultats réels décideront de sa pertinence.

Pour le lecteur, mesurer séparément le décalage visuel entre le curseur et la position transport, avec une cible de 50 ms à vitesse 1 sur machine de test. Une animation fluide peut suivre une carte musicalement erronée, d’où les deux évaluations distinctes.

Pour les performances, relever durée et mémoire par étape, préparation/décodage, inférence, features, DTW et rendu GP. Calculs lourds dans des Workers, lecture et UI disponibles, aucune copie PCM complète à chaque image.

TA1/TA2 réussissent lorsque la partition s’affiche, que les pistes se masquent/réaffichent et que le curseur suit le transport et les boucles. TA5 réussit lorsque l’alignement calculé et ses corrections passent les critères mesurés sur l’extrait choisi.

## 10. Première étape proposée

Implémenter **TA1**, puis **TA2**. Épingler alphaTab, embarquer ses ressources nécessaires sous `projects/tab-align/vendor/`, charger un GP de contrôle et le GP de Miss You, afficher basse/batterie/guitare et valider le suivi à vitesse 1 avec des repères manuels.

Cette validation débloque l’analyse automatique sur les stems existants. La préférence produit initiale reste un bouton explicite avec progression et état de vérification.

Les sources documentaires et le code actuel ont été analysés pour cette proposition. Aucune dépendance ajoutée, aucune inférence, aucun alignement sur Miss You et aucun test logiciel exécuté durant TA0.
