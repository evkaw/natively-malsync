# Natively + MAL-Sync for Mokuro and Bettermelon

- `natively-links.user.js`: Tampermonkey script. Natively levels, links and library highlights on Mokuro and Bettermelon, and saves finished episodes and volumes to your Natively library, on every site MAL-Sync works on.
- `malsync-pages/`: page definitions that let the MAL-Sync extension recognise both sites. Manga needs the script installed too.

## Install

1. Open [https://raw.githubusercontent.com/evkaw/natively-malsync/main/natively-links.user.js](https://raw.githubusercontent.com/evkaw/natively-malsync/main/natively-links.user.js) with Tampermonkey installed.
2. In MAL-Sync, add this under Settings > Chibi Repositories: `https://raw.githubusercontent.com/evkaw/natively-malsync/main/malsync-pages`

On every other site, the script only waits for MAL-Sync to say that it saved an episode or volume, then saves the same to Natively. That is why it asks for access to all sites.

Unofficial. Not affiliated with Natively, MAL-Sync, Mokuro or Bettermelon.
