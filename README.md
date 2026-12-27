# Traque — cache-cache / chasse à l'homme GPS

Appli **Android** (APK) + **page web** pour les joueurs sur iPhone, à partir du
même code. Tout le monde joue dans les mêmes parties : la synchro passe par
Firebase.

## Pourquoi cette appli

Un cache-cache ou une chasse à l'homme à l'échelle d'un quartier devient vite
frustrant : soit les chasseurs n'ont aucune piste, soit on partage sa position
exacte et il n'y a plus de jeu. Traque donne juste ce qu'il faut : une **zone
approximative**, révélée à intervalles réguliers, de plus en plus souvent vers la
fin de la partie.

- La **version web** existe parce qu'il suffit d'un joueur sur iPhone dans le
  groupe pour qu'une appli Android seule ne serve à rien.
- Le mode **Enquête**, façon Danganronpa, est venu ensuite : un jeu de meurtre et
  de procès grandeur nature, avec un maître du jeu.
- Chacun crée **son propre projet Firebase gratuit** : les positions passent par
  ta base, pas par un serveur commun à tout le monde.

## Comment ça marche

```
Téléphone du caché          Firebase (ta base)           Téléphone du chasseur
GPS → position exacte
    → floutage local   →   zone approximative      →   cercle ou case sur la carte
```

1. Le téléphone du caché lit son GPS et calcule lui-même une zone floue (cercle
   décalé, grille, position en retard…) dans `src/approx.js`.
2. À chaque révélation, **seule cette zone** est envoyée à Firebase Realtime
   Database.
3. Les règles de `database.rules.json` empêchent une équipe de lire les
   positions et le chat de l'autre : c'est refusé par la base, pas seulement
   masqué à l'écran.
4. Le même code (JavaScript + Vite) donne la page web et, avec Capacitor, l'APK
   Android, qui garde le GPS actif poche fermée.

Deux exceptions au floutage : si le maître du jeu active la pénalité de sortie de
zone, un caché sorti est révélé avec sa position exacte ; et en mode Enquête, les
positions exactes sont envoyées, mais seul le maître du jeu peut les lire.

**État du projet** : version 1.0.0. La logique est couverte par des tests
automatiques (`npm test`). Les règles Firebase du mode Enquête n'ont pas encore
été éprouvées avec une vraie partie à plusieurs téléphones.

---

# Guide pas à pas (Windows)

Compte environ 1 h la première fois, dont beaucoup d'attente de
téléchargements. Les étapes suivent l'ordre à respecter.

## Étape 0 — Installer les outils (une seule fois)

1. **Node.js 24 ou plus récent** : <https://nodejs.org> → version LTS → installe
   avec les options par défaut. Vérifie dans un terminal :
   ```
   node -v
   ```
   Il faut `v24.x` ou plus. (Capacitor 9 refuse les versions plus anciennes.)
2. **Android Studio** : <https://developer.android.com/studio>. Au premier
   lancement, laisse l'assistant installer le SDK Android (choix « Standard »).
   Il fournit aussi Java, rien d'autre à installer.
3. **Outils Firebase** (en ligne de commande) :
   ```
   npm install -g firebase-tools
   ```

> ⚠️ Place le dossier du projet dans un chemin **sans accent ni espace**
> (ex. `D:\Projets\Traque`, pas `D:\Téléchargement\…`) : sinon la compilation
> Android échoue avec « Your project path contains non-ASCII characters ».
> Si tu déplaces le dossier après coup, supprime `android\.gradle`,
> `android\.idea`, `android\build` et `android\app\build`, puis tape
> `firebase use <ton alias>` dans le nouveau dossier.

> Les commandes se tapent dans **PowerShell** ou **l'invite de commandes**,
> ouvert dans le dossier `traque` (dans l'explorateur : clic droit dans le
> dossier → « Ouvrir dans le terminal »).

## Étape 1 — Créer le projet Firebase

1. Va sur <https://console.firebase.google.com> → **Créer un projet** → nomme-le
   par exemple `mon-traque`. Google Analytics : **désactivé**.
2. Menu de gauche **Créer → Authentication** → **Commencer** → onglet
   **Méthode de connexion** → **Anonyme** → **Activer** → Enregistrer.
3. **Créer → Realtime Database** → **Créer une base de données** →
   emplacement **Belgique (europe-west1)** → **Démarrer en mode verrouillé**.
   (Les vraies règles seront envoyées à l'étape 4.)
4. **⚙ Paramètres du projet** (en haut à gauche) → en bas, **Vos applications**
   → icône **`</>`** (Web) → surnom `traque` → **ne coche pas** Firebase
   Hosting ici → **Enregistrer l'application**.
5. Firebase affiche un bloc `const firebaseConfig = { … }`. Recopie ces valeurs
   dans **`src/firebase-config.js`** à la place des `REMPLACER`.
   Vérifie que la ligne **`databaseURL`** est bien là (elle finit par
   `firebasedatabase.app`). Si elle manque, recopie-la depuis la page Realtime
   Database.
6. Vérifie :
   ```
   npm install
   npm run check-config
   ```
   → `✅ Configuration Firebase présente.`

Le plan gratuit (Spark) suffit : aucune carte bancaire n'est demandée.

## Étape 2 — Tester sur le PC (facultatif mais conseillé)

```
npm test
npm run dev
```
Ouvre l'adresse affichée (`http://localhost:5173`) dans Chrome **et** dans une
fenêtre de navigation privée : tu as deux joueurs. Crée une partie dans l'une,
rejoins-la avec le code dans l'autre. La géolocalisation du PC sert de GPS
(Chrome → F12 → ⋮ → *More tools* → *Sensors* pour simuler un déplacement).
`Ctrl + C` pour arrêter.

## Étape 3 — Compiler l'APK Android

```
npm run apk
```
La première fois, Gradle télécharge beaucoup de choses (5 à 15 min).
À la fin : `✅ APK prêt : android/app/build/outputs/apk/debug/app-debug.apk`

**Si ça échoue** avec une erreur de SDK introuvable : ouvre le projet dans
Android Studio une fois, il configure tout seul le chemin du SDK :
```
npx cap open android
```
Attends la fin de la barre « Gradle sync » en bas, puis menu
**Build → Build App Bundle(s) / APK(s) → Build APK(s)**.

**Installer sur les téléphones Android** : envoie `app-debug.apk` (Drive,
WhatsApp, câble USB…), ouvre-le sur le téléphone et autorise « installer des
applis inconnues » pour l'appli qui l'ouvre.

Au premier lancement de Traque :
- autorise la **localisation**, puis « **Toujours autoriser** » si Android le
  propose, pour que le GPS continue poche fermée ;
- autorise les **notifications** : c'est la notification « partie en cours »
  qui garde le GPS actif ;
- sur Xiaomi/Redmi : Paramètres → Applis → Traque → **Économiseur de batterie →
  Aucune restriction**.

> Si tu recompiles l'APK sur un autre PC, il faudra désinstaller l'ancienne
> version avant d'installer la nouvelle (la signature de debug change).

## Étape 4 — Mettre en ligne la version web (pour l'iPhone)

```
firebase login
firebase use --add
```
`firebase login` ouvre le navigateur pour te connecter avec ton compte Google.
Avec `firebase use --add`, choisis ton projet dans la liste, puis tape `default`
comme alias.

Ensuite, à chaque mise à jour :
```
npm run deploy
```
Cette commande compile la page, la publie **et envoie les règles de sécurité**
de la base (`database.rules.json`). Elle affiche l'adresse à la fin, du genre
`https://mon-traque.web.app`.

## Étape 5 — Côté iPhone

Envoie le lien à ton ami. Sur son iPhone :
1. Ouvrir le lien dans **Safari** (pas dans le navigateur intégré de WhatsApp
   ou Instagram : utiliser « Ouvrir dans Safari »).
2. **Partager → Sur l'écran d'accueil** : une icône Traque apparaît, elle
   s'ouvre en plein écran comme une appli.
3. Quand la page le demande, autoriser la localisation **« Lors de
   l'utilisation de l'app »**.

**Pendant la partie sur iPhone** : Traque doit rester **ouverte et l'écran
allumé**. Safari arrête le GPS dès que l'écran se verrouille. L'appli demande
elle-même à l'écran de ne pas se mettre en veille. Pour plus de sûreté :
Réglages → Luminosité et affichage → **Verrouillage auto → Jamais** le temps de
la partie. Un bandeau le rappelle aux cachés. Pas de vibration sur iPhone : les
alertes de révélation font un **bip** à la place (mode silencieux coupé).

## Étape 6 — Première partie de test

À deux, dans la même rue, avant la vraie partie :
- l'hôte crée la partie, l'autre rejoint avec le code ;
- **Modifier** les règles : 1 min pour se cacher, 5 min de chasse,
  révélations « Intervalle fixe » toutes les 1 min ;
- lancer, s'éloigner d'une centaine de mètres, vérifier que la zone du caché
  apparaît chez le chasseur à chaque minute.

## Mettre à jour plus tard

| Ce que tu as modifié | À faire |
|---|---|
| N'importe quoi dans le code | `npm run deploy` → la page web est à jour pour tout le monde immédiatement |
| Idem, pour Android | `npm run apk` → renvoyer le nouvel APK et l'installer par-dessus l'ancien |
| Seulement les règles Firebase | `firebase deploy --only database` |

Garde l'APK et la page web à la même version quand tu changes la façon dont
les données sont stockées, sinon les deux ne se comprendront plus.

---

# Comment jouer

1. Un joueur **crée la partie** : il devient le **MJ** (maître du jeu) et reçoit
   un code à 5 caractères. Le MJ joue aussi, en chasseur ou en caché.
2. Les autres **rejoignent** avec le code. **C'est le MJ qui attribue les rôles**
   (🔦 chasseur / 🫥 caché), ou tire un chasseur au hasard.
3. Le MJ règle la partie (**Modifier**) puis **Lance**. Sa position sert de
   centre à la zone de jeu.
4. **Phase de cache** : l'écran des chasseurs est noir avec un compte à rebours.
5. **Chasse** : à chaque révélation, chaque caché publie sa zone approximative.
   Les chasseurs voient la plus récente en gras, les deux précédentes en pâle.
   Le caché voit en pointillés bleus *ce que les chasseurs voient de lui*.
6. Un caché attrapé appuie sur **Je suis attrapé·e** (ou le MJ le marque).
7. Fin quand le temps est écoulé ou que tout le monde est attrapé.

## Réglages du maître du jeu

| Réglage | Détail |
|---|---|
| **Mode de jeu** | 🎯 **Classique** : un caché attrapé est éliminé · 🧟 **Contagion** : un caché attrapé devient chasseur · 🔪 **Enquête** : voir ci-dessous |
| Temps pour se cacher / durée de chasse | en minutes |
| **Mode d'approximation** | Cercle décalé · Cercle qui rétrécit · Grille carrée · Grille d'hexagones · Position en retard · Surprise (mode tiré au sort à chaque révélation) |
| Paramètres du mode | rayon, taille des cases, retard… |
| Anti-triangulation | le décalage du cercle ne change que si le caché bouge |
| **Révélations** | par défaut tous les **10 % du temps restant**, puis **toutes les minutes sous 10 min** ; pourcentage, intervalle mini, seuil, intervalle final modifiables, ou intervalle fixe ; aperçu de toutes les révélations |
| Alerte avant révélation | vibration (Android) ou bip (iPhone) N secondes avant |
| Zone de jeu | rayon autour du MJ ; sortir peut révéler la position exacte toutes les 30 s |
| Options | chasseurs visibles entre eux · cachés voient les chasseurs (approx.) |

## Chats d'équipe et outils du MJ

- **💬 Chat d'équipe** (dans le salon et pendant la partie) : les chasseurs ont
  leur chat, les cachés le leur. Personne ne peut lire le chat de l'autre
  équipe : c'est bloqué par les règles Firebase, pas seulement masqué.
  En mode Contagion, un caché attrapé devient chasseur et passe dans le chat
  des chasseurs ; en mode Classique, il est éliminé et garde le chat des cachés.
- **👑 Outils du MJ** : le MJ joue avec l'écran normal et ouvre cet onglet en
  cas de besoin. Il y trouve :
  - les **deux chats** (avec le nombre de messages non lus) ;
  - la liste des joueurs : **marquer attrapé**, **changer de rôle** (⇄) ;
  - une **annonce à tous** (📢), affichée et sonnée chez chaque joueur ;
  - la **révélation bonus**, **+5 min de jeu** et **terminer la partie**.
- Les chats sont vidés quand le MJ relance une manche (« Rejouer »).

# Mode 🔪 Enquête (façon Danganronpa)

Un jeu de meurtre et d'enquête grandeur nature. **Le MJ ne joue pas** : il
organise et son téléphone sert d'**arbitre** (il valide ramassages, meurtres,
pièges et découverte du corps). **Son appli doit rester ouverte, avec du
réseau**, pendant toute la partie. Il faut au moins 3 joueurs en plus du MJ.

1. **Exploration** — armes 🔪, poisons 🧪, pièges 🪤 et kits de fausse piste 🎭
   apparaissent dans la zone. On les ramasse **en marchant dessus** (🎒).
2. **Meurtre** — n'importe qui peut tuer, **un seul meurtre par manche** :
   - **arme** : « Utiliser » sur un joueur à portée (15 m par défaut) → mort immédiate ;
   - **poison** : même chose, mais la victime meurt quelques minutes plus tard ;
   - **piège** : posé à ta position, il s'arme puis tue le premier qui passe ;
   - **fausse piste** : un faux indice accusant quelqu'un, déposé à ta position.
   Une tentative ratée ne prévient personne. La victime reçoit un écran « Tu es
   mort·e » : selon le réglage, elle reste sur place ou peut partir (corps virtuel).
3. **Découverte** — le corps est trouvé quand **2 joueurs autres que le tueur**
   passent à côté (réglable). Tout le monde est prévenu : c'est l'enquête.
4. **Enquête** — des indices 🔎 apparaissent : rapport d'autopsie, arme du
   crime ou flacon de poison, témoignage (le tueur + un innocent proche), et les
   fausses pistes. On les récupère en marchant dessus. Le MJ voit tout (qui a
   tué, comment, quand) et peut **placer ses propres indices** ou **rédiger des
   documents** pour le procès.
5. **Procès** — en vrai, au lieu choisi par le MJ. Ses documents sont distribués
   à tous ; les preuves restent dans les téléphones et **n'apparaissent chez les
   autres que si leur propriétaire les présente** (⚖️ / 🎒 → Présenter).
6. **Vote** — le MJ arrête le procès quand il veut. Chacun a un temps limité ;
   un joueur qui n'a pas voté compte en **vote blanc** ou **vote aléatoire**
   (réglable). Si la majorité désigne le tueur, il est éliminé et **la partie
   continue** (zone agrandie, nouveaux objets). Sinon, **tout le monde perd sauf
   le tueur**. La partie se termine aussi quand il reste moins de 3 joueurs.

**Confidentialité** : dans ce mode, les positions exactes de tous les joueurs
sont envoyées, mais **seul le MJ** peut les lire (règles Firebase). Les
inventaires, les votes et les secrets du meurtre sont aussi réservés au MJ.

# Pour aller plus loin

- **Ajouter un mode d'approximation** : une entrée dans `MODES` de
  [`src/approx.js`](src/approx.js) (`label`, `icon`, `desc`, `params`,
  `compute`). L'écran de réglages l'affiche automatiquement. Ajoute un test dans
  `test/logic.test.js`.
- **Compiler l'APK par GitHub** plutôt que sur le PC : le workflow
  `.github/workflows/android.yml` le fait quand tu le lances à la main (Actions →
  « APK Android » → Run workflow, puis Artifacts). Il lui faut une vraie
  configuration Firebase : fais-le dans une copie **privée** du dépôt.
- **Faire le ménage** : les anciennes parties restent dans la base ; supprime
  le nœud `games` depuis la console Firebase de temps en temps.
- **Confidentialité** : en modes Classique et Contagion, la position exacte d'un
  caché ne quitte pas son téléphone, sauf pénalité de sortie de zone. Celle des
  chasseurs circule, lisible par les autres chasseurs. En mode Enquête, voir plus
  haut. Les règles sont dans `database.rules.json`.
- **Avant de publier ton dépôt** : `src/firebase-config.js` est livré avec des
  valeurs `REMPLACER`. Garde ta vraie configuration chez toi.

# Licence

Copyright (C) 2026 fLO

Traque est un logiciel libre : tu peux le redistribuer et le modifier selon les termes de la **GNU General Public License**, version 3 ou, à ton choix, toute version ultérieure. Il est fourni **sans aucune garantie**. Le texte complet est dans [LICENSE](LICENSE).

En résumé : chacun peut utiliser, étudier, modifier et partager ce projet, à condition que toute version redistribuée reste sous la même licence, avec son code source.
