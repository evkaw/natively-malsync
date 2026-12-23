# Natively + MAL-Sync for Mokuro and Bettermelon

- `natively-links.user.js`: Tampermonkey script. Natively levels, links and library highlights on Mokuro and Bettermelon, and saves finished episodes and volumes to your Natively library, on every site MAL-Sync works on.
- `malsync-pages/`: page definitions that let the MAL-Sync extension recognise both sites. Manga needs the script installed too.

## Install

1. Open [https://raw.githubusercontent.com/evkaw/natively-malsync/main/natively-links.user.js](https://raw.githubusercontent.com/evkaw/natively-malsync/main/natively-links.user.js) with Tampermonkey installed.
2. In MAL-Sync, add this under Settings > Chibi Repositories: `https://raw.githubusercontent.com/evkaw/natively-malsync/main/malsync-pages`

On every other site, the script only waits for MAL-Sync to say that it saved an episode or volume, then saves the same to Natively. That is why it asks for access to all sites.

Undo in MAL-Sync's message, or in the script's own, takes back exactly what that save added on Natively.

## Add your own sites

Open an episode or volume on the site, then choose "Add this site…" from the script's Tampermonkey menu and check the title and number it found. From then on a small box in the corner shows the Natively level and a "mark watched" or "mark read" button. An episode is saved by itself at 85% when the page's player can be seen; it is also saved when you go on to the next episode or volume after 10 minutes or more.

To have MAL-Sync save to AniList or MyAnimeList there too, open its settings, then Custom Domains, choose `MyAnimeSites` or `MyMangaSites`, and enter the address the script shows. The repository from step 2 is needed for that.

Unofficial. Not affiliated with Natively, MAL-Sync, Mokuro or Bettermelon.
