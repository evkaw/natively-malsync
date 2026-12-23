# Natively + MAL-Sync for Mokuro and Bettermelon

- `natively-links.user.js`: Tampermonkey script. Natively levels, links and library highlights on Mokuro and Bettermelon, and saves finished episodes and volumes to your Natively library.
- `malsync-pages/`: page definitions that let the MAL-Sync extension recognise both sites. Manga needs the script installed too.

## Install

1. Open [https://raw.githubusercontent.com/evkaw/natively-malsync/main/natively-links.user.js](https://raw.githubusercontent.com/evkaw/natively-malsync/main/natively-links.user.js) with Tampermonkey installed.
2. In MAL-Sync, add this under Settings > Chibi Repositories: `https://raw.githubusercontent.com/evkaw/natively-malsync/main/malsync-pages`

What MAL-Sync tracks on other sites reaches Natively through AniList: open anilist.co once while signed in, so the script learns your AniList name. It then checks your public AniList activity while one of the pages above is open.

Unofficial. Not affiliated with Natively, MAL-Sync, Mokuro or Bettermelon.
