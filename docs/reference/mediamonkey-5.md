# MediaMonkey 5 Reference

> **Reference**: What MediaMonkey 5 can do for the MediaMonkey 5 Download Cleanup project, checked against the installed app and its add-on source.

**Status**: Add-on API and in-app checks complete. Mako Clean 1.1.0 (preview and Apply) checked in the app. The duplicate check and final move in the [download workflow](#download-workflow-monitor-check-organize) have no recorded run yet
**Last Updated**: 30 December 2026

---

## Overview

The MediaMonkey 5 Download Cleanup project (MAK-193 to MAK-204) uses MediaMonkey to clean and organize fresh slskd downloads. This doc records which MediaMonkey features that plan can rely on. Read it before you build or change the Mako Clean add-on, or the monitored folder and Auto-Organize setup.

**Version:** the installed app is **MediaMonkey 2024.2.2.3222** (`C:\Program Files (x86)\MediaMonkey\MediaMonkey.exe`). MediaMonkey 2024 is the release after MediaMonkey 5 and runs the same add-on framework, so "MM5" in the project issues means this app.

**How the answers were found:**

* **Add-on API:** from the JavaScript and TypeScript that ships with the app, in `C:\Program Files (x86)\MediaMonkey\typescript\src\` and `C:\Program Files (x86)\MediaMonkey\dialogs\`. MediaMonkey's own UI is built on the same API an add-on uses, so its code shows exactly which calls exist. The native objects (`Track`, `app.filesystem`, ...) have no published type file, so a call only counts as confirmed if the app's own code uses it. File and line references below are for build 3222.
* **Add-on structure:** from the first-party add-ons in [ventismedia/mediamonkey-addons](https://github.com/ventismedia/mediamonkey-addons) and the [Getting Started (Addons)](https://www.mediamonkey.com/wiki/Getting_Started_(Addons)) wiki page.
* **Current settings:** from `%APPDATA%\MediaMonkey5\MediaMonkey.ini` on this PC.

The public API reference at <https://www.mediamonkey.com/docs/api/> no longer has per-class pages (`classes/Track.html` returns 404), so nothing here links to it.

---

## Summary for the project

| Project need | Answer | Affects |
|------|------|------|
| Add-on writes Genre, Grouping, Album Artist | **Yes.** Fields `genre`, `groupDesc`, `albumArtist`, saved with `commitAsync()` | MAK-197, MAK-199, MAK-200 |
| The write reaches the file | **Yes, when "Update tags when editing properties" is on.** It's on here | MAK-197 |
| Add-on runs when new tracks arrive | **Yes.** A monitored-folder scan fires `trackAdded`, and the track's tags are already read (check 7) | MAK-201 |
| Add-on reads the exported genre map | **Yes.** `app.filesystem.loadTextFromFileAsync(path)` | MAK-195, MAK-199 |
| Add-on removes one ID3 comment frame | **No.** Only the single Comment field, or a whole ID3v1 or ID3v2 tag | `fix_comments.py` stays in Python |
| Packaging and install | `.mmip` (a renamed ZIP), installed from **Tools > Addons > Add** | MAK-197 |
| Auto-Organize by Grouping | **Yes.** Grouping is an Auto-Organize mask field, confirmed in the app (check 6) | MAK-201 |
| Auto-Organize skips a blank Grouping | **Yes,** with an auto-playlist as the rule's criteria (check 6). "Grouping is not empty" alone also covers `C:\Supercollection`; use the playlist in [Set up once](#set-up-once) | MAK-201 |
| Auto-Organize runs by itself | **Gold only** ("Automatically organize files (during scans or edits)"). This install is Gold and offers it (check 6) | MAK-201 |
| Monitored folders | **Work here** with no Gold prompt (check 8) | MAK-201 |
| Edition | **Gold**, build 2024.2.2.3222 | MAK-201, MAK-203 |
| M4A Grouping set in MM reaches Mako | **Yes.** Mako's Local scan shows it as the SuperGenre | MAK-202 |
| Grouping edit in MM keeps Serato BPM and key | **Yes** | MAK-197, MAK-199 |
| MM sees tag edits made by other tools | **Only after a rescan** | MAK-201 |
| Dependabot PR #144 (music-metadata 12.5) | Mako's Local scan shows the same genre and Grouping as production for MP3, FLAC and M4A (check 9) | MAK-230 |

---

## Add-on API

### Can an add-on read and write Genre, Grouping and Album Artist on the selected tracks? Does a write reach the file straight away?

**Yes, to both, if "Update tags when editing properties" is on.**

* **Getting the selected tracks:** `uitools.getSelectedTracklist()`, then `await tracklist.whenLoaded()`. Loop with `listAsyncForEach(tracklist, async (track, next) => { ...; next(); })`. Source: [copy-and-swap-fields/actions_add.js](https://github.com/ventismedia/mediamonkey-addons/blob/master/copy-and-swap-fields/actions_add.js) (`copyFieldToField`).
* **Field names on a track:**

  | Tag | Track property | Source |
  |-----|----------------|--------|
  | Genre | `track.genre` | `typescript\src\controls\trackListView.ts:327-341` |
  | Grouping | `track.groupDesc` (not `grouping`) | `typescript\src\controls\trackListView.ts:1294-1306`, `typescript\src\templateFormats.ts:62` |
  | Album Artist | `track.albumArtist` | `copy-and-swap-fields/actions_add.js` (`supportedFields`) |
  | Comment | `await track.getCommentAsync()` / `await track.setCommentAsync(text)` | `typescript\src\controls\trackListView.ts:1081-1099` |

* **Several genres on one track:** `track.genre` holds them as one string. The app shows it with `utils.multiString2VisualString(track.genre)`, which uses the separator `"; "` (`MultiStringSeparator=; ` in `MediaMonkey.ini`). In the file, MM writes them as separate TCON values, not one string (check 2).
* **Saving:** set the properties, then call `commitAsync()` on the track or on the whole list. Source: `copy-and-swap-fields/actions_add.js` calls `tracklist.commitAsync()` after the loop, and MediaMonkey's own rating control calls `itm.commitAsync()` (`typescript\src\templates.ts:942-952`). The forms seen in the app's code are:
  * `commitAsync()`: the normal save.
  * `commitAsync({ forceSaveToDB: true })`: also adds a track that isn't in the library yet (`templates.ts:942`).
  * `commitAsync({ tagModified: true })`: what the Properties dialog sends after a tag edit (`dialogs\dlgTrackProperties.js:696-698`).
* **Does it reach the file?** It depends on **Tools > Options > Library > Tags & Playlists > "Update tags when editing properties"** (`Options.StoreID3AfterEdit`; `dialogs\dlgOptions\pnl_TagsAndPlaylists.html:33`, `pnl_TagsAndPlaylists.js:64`). It's **on** on this PC (`StoreID3AfterEdit=1`). With it off, edits stay in the library database until you run **Synchronize tags** (`app.trackOperation.updateTags(tracks, true)`, `typescript\src\actions.ts:7940-7956`).
* **Other settings that affect the write**, as set here: MP3 tags are written as ID3v2.3 (`StoreID3v2Version=3`), and "Modify timestamp when updating tags" is on (`ModifyTimeOnTag=1`).

**Caveat:** whether `commitAsync()` writes M4A and FLAC tags as well as MP3 isn't visible in the JavaScript. Check 3 shows that an M4A Grouping edit made in MM's own UI reaches the file. A write from an add-on's `commitAsync()` hasn't been tested on M4A or FLAC.

### Can an add-on run when a monitored folder adds tracks, or only from a menu action?

**Both. A monitored-folder scan fires `trackAdded`, with the tags already read (check 7).**

* **Menu action:** define it in `actions_add.js` and push it into a menu, e.g. `window._menuItems.editTags.action.submenu`. Source: [copy-and-swap-fields/actions_add.js](https://github.com/ventismedia/mediamonkey-addons/blob/master/copy-and-swap-fields/actions_add.js). The wiki says custom actions must be defined in `actions_add.js` ([Getting Started (Addons)](https://www.mediamonkey.com/wiki/Getting_Started_(Addons))).
* **On startup:** an `init.js` at the add-on root runs at startup. Wrap the code in `window.whenReady(() => { ... })`. Source: [output-now-playing-to-file/init.ts](https://github.com/ventismedia/mediamonkey-addons/blob/master/output-now-playing-to-file/init.ts).
* **On new tracks:** `app.listen(app, 'trackAdded', (track) => { ... })`. MediaMonkey's own device sync uses it, with the comment "a new track was added to library right now" (`typescript\src\helpers\mediaSync.ts:2949-2953`). A sibling event `app.listen(app, 'trackModified', (track) => ...)` fires when a track changes (`mediaSync.ts:2943-2947`).
* **Confirmed in the app (check 7):** a monitored-folder scan of one new MP3 raised `trackAdded`, and `track.genre` was already filled in. The event is raised in native code, which doesn't ship, so this was the only way to find out. Not tested: a scan that adds many tracks at once. The test add-on overwrites its file on each event, so it was run with one track.
* **Caution for MAK-201:** a handler that edits and commits the track will itself raise `trackModified`, and Auto-Organize can also run "during scans or edits". The add-on must not react to its own writes.

### Can an add-on read a local file, such as the exported genre map?

**Yes.** `app.filesystem.loadTextFromFileAsync(path)` returns a promise of the file's text. MediaMonkey's filter editor uses it to load a preset file the user picked (`typescript\src\controls\filterEditor.ts:176-182`).

Related calls that the app's own code uses:

* `app.filesystem.fileExistsAsync(path)`: check the map file is there before reading it.
* `app.filesystem.saveTextToFileAsync(path, text)`: write a text file, e.g. a preview report. Source: [output-now-playing-to-file/init.ts](https://github.com/ventismedia/mediamonkey-addons/blob/master/output-now-playing-to-file/init.ts).
* `app.utils.dialogOpenFile(dir, ext, filter, title)`: let the user pick the file (`filterEditor.ts:177`).
* `app.filesystem.getUserFolder()` and `app.filesystem.getDataFolder()`: base folders for a default path (`typescript\src\viewHandlers.ts:5336`).
* `app.getValue(key, default)`: read a saved add-on setting, such as the map path. Source: `output-now-playing-to-file/init.ts`.

### Can an add-on remove a single ID3 comment frame?

**No (as expected).** The API works on fields, not frames:

* **Comment:** one value per track, through `getCommentAsync()` and `setCommentAsync(text)` (`trackListView.ts:1081-1099`). There's no way to pick a comment by its descriptor or language, as `fix_comments.py` does.
* **Extended tags:** `track.getExtendedTagsAsync()` and `track.setExtendedTagsAsync(json)` read and write the custom title/value pairs on the Properties dialog's Custom tab (`dialogs\dlgTrackProperties\tabCustom.js:128-148`). They don't expose comment frames.
* **Whole tags:** `app.trackOperation.stripID3TagsFromFiles(tracks, 'ID3v1' | 'ID3v2')` removes the entire ID3v1 or ID3v2 tag (`typescript\src\actions.ts:1629-1644`, `7956`). That's far too broad for this job.

So `fix_comments.py` stays in Python, as the project assumed.

### How are add-ons packaged and installed?

* **Package:** a `.mmip` file, which is a ZIP renamed. The files go at the root of the ZIP, not in a subfolder ([Getting Started (Addons)](https://www.mediamonkey.com/wiki/Getting_Started_(Addons))).
* **`info.json`** (required, at the root): `title`, `id`, `description`, `version` (three numbers, e.g. `1.0.0`). Optional fields include `type` (e.g. `"metadata"`), `author`, `icon`, `minAppVersion`, `config` and `updateURL`. Example: [copy-and-swap-fields/info.json](https://github.com/ventismedia/mediamonkey-addons/blob/master/copy-and-swap-fields/info.json).
* **Code files:** `actions_add.js` (actions and menus), `init.js` (runs at startup), and `<name>_add.js` files that are appended to the app's own file of that name. Dialogs go in `dialogs/` as an `.html` and `.js` pair. Example: [split-multi-value-fields](https://github.com/ventismedia/mediamonkey-addons/tree/master/split-multi-value-fields).
* **Settings page:** `config.html` and `config.js` at the root, with `load` and `save` functions. Example: [output-now-playing-to-file](https://github.com/ventismedia/mediamonkey-addons/tree/master/output-now-playing-to-file).
* **Build:** Ventis packs its add-ons with [pack-mmip](https://github.com/JL102/pack-mmip) ([Makefile](https://github.com/ventismedia/mediamonkey-addons/blob/master/Makefile)). Zipping the folder by hand also works.
* **Install:** **Tools > Addons > Add**, pick the `.mmip`, then reload the window when asked. Installed add-ons live in `%APPDATA%\MediaMonkey5\Scripts\<id>\`.
* **TypeScript:** optional. The first-party add-ons mix `.js` and `.ts`, and the app ships its own sources in `C:\Program Files (x86)\MediaMonkey\typescript\` for reference.

---

## In MediaMonkey

These were run on **copies** of files, in a test folder outside Supercrates. Some answers came from the app's settings and code first and were then confirmed in the app. The numbers match the checklist on MAK-193.

| # | Question | Answer | Status |
|---|----------|--------|--------|
| 1 | Edition (Gold or free) and build number | **Gold**, build **2024.2.2.3222** (build from `MediaMonkey.exe`, edition from **Help > About**) | Done |
| 2 | How MM stores several genres on one track | **Separate values.** Setting Genre to `Soul; Funk` in MM and saving wrote an ID3v2.4 TCON frame holding `['Soul', 'Funk']`, not the single string `Soul; Funk`. The `"; "` separator is only how MM shows them. Tested on a copy of `34 Proud Mary.mp3`, 16 November 2026. Not tested: ID3v2.3 files, and whether the copy was already ID3v2.4 before the edit (`StoreID3v2Version=3` says new tags are v2.3) | Done |
| 3 | M4A: set Grouping in MM, then run Mako's Local scan. Does `super_genre` show the value? | **Yes.** Grouping `House` set in MM shows as the SuperGenre in Mako's Local tab | Done |
| 4 | Serato: change Grouping in MM on an analysed MP3 copy. Are BPM and key still there in Serato? | **Yes.** BPM and key are kept | Done |
| 5 | Mako Step 5 on a file MM knows. Does MM show the new Grouping without a manual rescan? | **No.** MM shows the old Grouping until **File > Add/Rescan files to the Library**, then the new one. A rescan re-reads the tags of changed files (`RescanDBInfo=1`, `RescanModifFilesOnly=1`). No folders are monitored yet (`FolderCount=0`) | Done |
| 6a | Auto-Organize: can the destination use Grouping? | **Yes.** Grouping is one of the mask fields (`typescript\src\masks.ts:30`, `107`). Pick it with the mask editor's field list, e.g. `Supercrates\<Grouping>\<Artist> - <Title>`. The mask worked in the app | Done |
| 6b | Can it run by itself? | **Only with Gold**: "Automatically organize files (during scans or edits)" (`dialogs\dlgOptions\pnl_AutoOrganize.js:14-18`). This install is Gold and offers the option. Off here (`DoInBackground=0`). It can also be run by hand on selected tracks with **Tools > Organize files** (Ctrl+R) | Done |
| 6c | Can it skip tracks with a blank Grouping? | **Yes.** A rule's criteria are collections, genres or playlists, not a free filter (`dialogs\dlgAutoOrganizeRule.js:47-80`). An auto-playlist "Grouping is not empty" as the criteria skipped the blank-Grouping tracks. Creating or editing collections needs Gold (`dialogs\dlgOptions\pnl_MediaTree.js:225-260`), which this install has | Done |
| 7 | Does a monitored-folder scan fire `trackAdded`, with the tags already read? | **Yes.** With the test add-on below, `mm-trackadded-test.txt` appeared with the genre filled in. Tested with one new MP3 | Done |
| 8a | Gold: monitored folders | No Gold check in the monitored-folders code (`typescript\src\controls\monitoredFoldersView.ts`). Schedules offered: One time, Manual, At startup, Continuously. Ran with no Gold prompt | Done |
| 8b | Gold: Auto-Organize | Running it by itself is Gold (6b). **Tools > Organize files** by hand ran with no Gold prompt | Done |
| 8c | Gold: web lookup | Looking up tracks during a scan is Gold (`typescript\src\uitools.ts:3018`). Auto-tag from web is coded to ask for Gold after the first batch (`dialogs\dlgAutotag.js:141-143`); on this Gold install it ran with no prompt | Done |
| 8d | Gold: duplicate finding | The duplicate-content view (**List (by Content)**, `app.db.runDuplicateAnalyze()`) has no Gold check (`typescript\src\viewHandlers.ts:484-515`). Ran with no Gold prompt | Done |
| 9 | Mako's Local scan on the Dependabot PR #144 preview (music-metadata 12.5) vs production. Do genre and Grouping match for MP3, FLAC and M4A? | **Yes.** Every file matched (for MAK-230) | Done |

This install is Gold, so check 8 shows only that none of these features asked for Gold here. It doesn't show which ones a Standard install would lock; for that, the code notes in 8a–8d are the best guide.

### How to run the checks

1. **Edition:** **Help > About**. Note Gold or Standard.
2. **Multi-genre storage:** on a copy of an MP3, set Genre to `House; Deep House` in MM and save. Read TCON with mutagen:

   ```bash
   python -c "import sys; from mutagen.id3 import ID3; t = ID3(sys.argv[1]); print(t.version, [f.text for f in t.getall('TCON')])" "<file>"
   ```

   Two values look like `[['House', 'Deep House']]`; one string looks like `[['House; Deep House']]`. Don't use `mp3_metadata_demo.py detailed` for this: it prints two values as `House Deep House`, which looks like one string.
3. **M4A Grouping:** on a copy of an M4A, set Grouping to a SuperGenre (e.g. `House`) in MM and save. Run Mako's Local scan on that folder. In the Local tab, check the track's SuperGenre.
4. **Serato:** copy an MP3 that Serato has analysed (it has BPM and key). Set Grouping on the copy in MM and save. Add the copy to Serato. Check BPM and key.
5. **Edits from other tools:** add a folder of copies to MM's library. Run Mako Step 5 on the same folder. Without rescanning, look at the Grouping column in MM. Then rescan the folder (**File > Add/Rescan files to the Library**) and look again.
6. **Auto-Organize:** in **Tools > Options > Library > Auto-Organize**, add a rule with a mask that uses Grouping. Try an auto-playlist ("Grouping is not empty") as the criteria. Select the test tracks and run **Tools > Organize files** (Ctrl+R). Note whether "Automatically organize files (during scans or edits)" is offered.
7. **`trackAdded` on a monitored-folder scan:** this answers the API question above. With a test add-on whose `init.js` is:

   ```javascript
   window.whenReady(() => {
       app.listen(app, 'trackAdded', (track) => {
           app.filesystem.saveTextToFileAsync(
               app.filesystem.getUserFolder() + 'mm-trackadded-test.txt',
               track.path + ' | genre=' + track.genre + ' | grouping=' + track.groupDesc);
       });
   });
   ```

   add a test folder as a monitored folder, copy one new MP3 into it, and run the scan. If the text file appears with the track's genre filled in, the event fires and the tags are read by then. (The file is overwritten on each event, so test with one track.) Remove the add-on afterwards.
8. **Gold features:** while you're in the app, note which of these ask for Gold: monitored folders, **Tools > Organize files**, auto-tag from web after the first batch, and the **List (by Content)** duplicate view.
9. **Dependabot preview scan (MAK-230):** make sure the test folder has at least one MP3, one FLAC and one M4A copy. Run Mako's Local scan on it on the PR #144 Vercel preview, then on production. Compare the genre and Grouping columns for every file.

---

## Mako Clean add-on

Built in MAK-197, MAK-199, MAK-200 and MAK-202. The source is in `mediamonkey/mako-clean/`.

**Rule** the add-on runs on each selected track:

* **Grouping from the SuperGenre map** (MAK-199). It maps the track's first genre with `matchGenre` (`src/utils/superGenreMapping.ts`): see [How genres are matched](#how-genres-are-matched). It replaced Mako's Downloads tab, which used the same function (removed in MAK-238). If Grouping already equals the SuperGenre, nothing changes. A different existing Grouping shows as **Overwrite**. Tracks with no genre, or a genre that isn't in the map, are listed with the reason.

**Built but not turned on:** "Mixed by" removed from Album Artist (MAK-200, `src/core/rules/albumArtistMixedBy.ts`). It's the same rule as `python/fix_album_artist.py`, with the result trimmed. Album Artist is left alone until this is decided. A scan of `C:\Supercrates` on 21 November 2026 (8,979 MP3, FLAC and M4A files) found 12 such tracks. All 12 are MP3s from one DJ mix album in `Bass\UK Garage`: Album Artist "Mixed by DJ Ed Case", album "Sound of the Pirates 2". No other mix credits (such as "Mix by", "Compiled by" or "Mixed By:") were found in Album Artist or Artist. To turn the rule on, add it after `superGenreGrouping` in `src/core/rules/index.ts`.

M4A gets Grouping the same way as MP3 and FLAC, because MM writes the tag (MAK-202).

### How genres are matched

Since 1.2.0 (MAK-249). The genre has to be in the map; a near miss is listed, never guessed.

1. **First genre only.** Text after the first `/`, `,`, `:` or `;` is ignored, so `House/Techno` is `House`. If the whole text is a map entry, that wins. If the first genre isn't in the map, the later ones aren't tried.
2. **Exact match,** ignoring case.
3. **Spelling variant.** Hyphens, spaces, and `&` / `and` / `n` don't count as differences: `Trip-Hop` is `trip hop`, `Drum n Bass` is `drum & bass`.
4. **Anything else stays.** Grouping isn't changed, and the preview names the closest map entry. `Progressive Deep House` shows `deep house`. Correct the genre, or map it in Genre Tools and download the map again.

Mako Clean never changes the Genre tag itself.

### Install

1. Run `npm run mm:package`. It builds `mediamonkey/dist/mako-clean.mmip`.
2. In MM, go to **Tools > Addons > Add**, pick the `.mmip` and reload when asked.
3. On Mako's **Genre Tools** page, click **Download for MediaMonkey**. This saves `mako-genre-map.json`.
4. In **Tools > Addons**, open the settings for **Mako Clean** and set **Genre map file** to that file.

Download the map again after you change mappings in Mako. The add-on reads the file on every run, and the preview shows when the map was exported.

### Can an add-on move files? (MAK-246)

**Yes,** with the call the Organize dialog uses: `app.trackOperation.autoOrganize(tracks, newNames, isMoving, addToLib, removeEmpty)` (`dialogs\dlgAutoorganize.js:169`). Tested in the app on 30 December 2026 with a temporary add-on, on copies of two MP3s, a FLAC and an M4A.

| Question | Answer |
|----------|--------|
| Does it create missing folders? | **Yes** |
| Does the library entry follow the file? | **Yes.** `track.path` changes and `track.id` stays the same |
| MP3, FLAC and M4A? | **All three** |
| Destination already exists? | **MM asks.** If you approve, the existing file is replaced |
| Does it return anything to wait on? | **No,** it returns `undefined`. `track.path` changes once the move is done |
| What does `removeEmpty` delete? | Every folder the move empties, **including the top folder the tracks came from** |

All four paths changed about 7 seconds after the call, which includes answering the overwrite question. Not tested: a file that's in use, a move to another drive, and whether a folder that still holds a non-audio file is kept.

### Use

1. Select tracks and choose **Edit Tags > Mako: Clean selected tracks...**.
2. The preview lists every change: track, file, field, current value, new value, and whether it overwrites a value. Tracks no rule changed are listed with the reason. Nothing is written yet.
3. Click **Apply**. The add-on runs the rules again on the tags as they are at that moment, then saves each changed track with `commitAsync()`. Tracks with no change aren't rewritten. It then moves the tracks that have a ready folder. If a track's save fails, it isn't moved. A summary shows how many tracks were changed, unchanged, skipped, failed, moved and left in downloads, with the reasons.

**Ready folders** (MAK-247, MAK-248). For tracks inside the downloads folder, the preview shows where each one goes, and Apply moves it there after saving its tags.

| Track | Goes to |
|-------|-------------|
| First genre maps to a SuperDJ SuperGenre (the ten with a Supercrates folder) | `C:\Supercrates\0_READY\<SuperGenre>\<Genre>\<Artist> - <Title>` |
| First genre maps to any other SuperGenre | `C:\Supercollection\0_READY\1_Artists\<Album Artist>\<Album>\<track number> <title>`, or `0_READY\2_COMPILATIONS\<Album>\<Artist> - <Title>` for Various Artists. Both match the permanent folders. A track with no track number or title keeps its file name |
| Blank or unmapped genre, or one that isn't an exact or variant match | Stays, with the reason |

A track also stays when its new path already exists, or when another selected track would get the same one. Tracks outside the downloads folder only get Grouping. The three folders are in the add-on's settings.

Apply puts `mako-keep-this-folder.txt` in the downloads folder so MM doesn't delete that folder when it's emptied. Leave the file there. After the move, Apply checks every file and lists any it can't confirm.

**Not done by the add-on:** Album Artist (see above), comment frames (`fix_comments.py` stays in Python) and running by itself when tracks arrive (MAK-201).

---

## Download workflow: monitor, check, organize

Drafted for MAK-201 and MAK-198 on 16 December 2026, and changed for the ready folders in MAK-248, from MediaMonkey's source, its settings on this PC, and a read-only scan of the files. Mako Clean 1.1.0 has been checked in the app; the duplicate check and the final move have no recorded run yet. Anything the source couldn't settle is under [Still to confirm in the app](#still-to-confirm-in-the-app).

### What the settings are based on

* **Supercrates has two folder levels, not one.** All 8,964 tracks (MP3, FLAC, M4A) are at `C:\Supercrates\<SuperGenre>\<Genre>\<Artist> - <Title>`. The top folder equals Grouping on 8,833 of them, the second folder equals Genre on 8,853, and the file name is `Artist - Title` on 8,798. Most of the other file names differ only in characters Windows doesn't allow.
* **"Grouping is not empty" is too wide on its own.** MM's library has 39,904 tracks. 16,160 tracks outside Supercrates already have a Grouping, all of them in `C:\Supercollection`. A rule with only that condition would cover them too.
* **Downloads often arrive with a Grouping.** 91 of the 92 files in the downloads folder have one, and 67 of those are SuperGenres with no Supercrates folder (Jazz, Rock, Indie-Alternative, Pop). Mako Clean replaces the Grouping from the genre, and sends only the ten SuperGenres with a folder to Supercrates.
* **Organize files (Ctrl+R) doesn't read the Auto-Organize rules.** The dialog uses the mask in its own **Destination** box and the tracks you selected (`dialogs\dlgAutoorganize.js`). When you organize by hand, the playlist is what keeps other tracks out.

### Set up once

**1. Monitored folder.** **File > Add/Rescan files to the Library**

| Setting | Value |
|---------|-------|
| **Add location > Local storage** | `C:\Supercollection\99_TO_BE_CLEANED\Soulseek Downloads\complete` |
| **Schedule** for that folder | **At startup & Continuously** |
| **Media Type** for that folder | **Music** |
| **Lookup missing information via Auto-tag** | Off. A trial was canceled because no downloads had a blank genre (MAK-203) |
| Other folders in the list | Leave unticked, or set to **Manual** |

Click **Scan now** the first time, which also saves the list. Don't add the `downloading` folder: it holds unfinished files.

**2. Library options.** **Tools > Options > Library**

| Setting | Value | Now |
|---------|-------|-----|
| **Update file info from tags when rescanning files** | On | On |
| **Only for files with changed timestamp or size** | On | On |
| **Remove unavailable items** | Off | Off |
| **Show scan results dialog** | Off, if the dialog gets in the way | On |

**3. Auto-playlist "Ready for Supercrates".** Right-click **Playlists > New AutoPlaylist**. Mako Clean has already sorted these tracks, so one condition is enough:

* **Path** contains `Supercrates\0_READY`

**4. Destination mask.** Select a track in the playlist and press **Ctrl+R**. Set **Destination** to:

```text
C:\Supercrates\<Grouping>\<Genre>\<Artist> - <Title>
```

Pick the fields from the **>>** button so they are spelled the way MM expects. Choose **Move and rename files**, and tick **Delete emptied folders**. MM remembers the mask.

**5. Collection "Downloads + Supercrates"**, for the duplicate check. **Tools > Options > Library > Collections & Views > New**. Either condition may match:

* **Path** contains `C:\Supercrates` (this includes `0_READY`)
* **Path** contains `Soulseek Downloads\complete`

The whole library isn't a useful scope: 5,066 of its tracks share an artist and title with another track. Within Supercrates alone it's 58.

### For each batch of downloads

1. **Wait for the tracks to appear** in MM. No manual scan is needed.
2. **Run Mako Clean** on them ([Use](#use)). Check **Moves to** in the preview: every Supercrates path should use a genre folder you recognise. Then Apply.
3. **Fix what stayed.** The summary gives each reason. For a blank genre, or one that isn't in the map, correct it or map it in Genre Tools. Then run Mako Clean on those again.
4. **Check for duplicates** (next section).
5. **Organize the DJ tracks.** Open **Ready for Supercrates**, select all and press **Ctrl+R**. Read the **New Path** column before you click OK. The path should only lose `0_READY`. If the genre folder differs too, the Genre tag holds several genres or another spelling (`House; Techno`, `Tech-House`). Set Genre to the folder's name first. `C:\Supercollection\0_READY` holds its own `1_Artists` and `2_COMPILATIONS`. Move their contents to the folders of the same name in `C:\Supercollection`, inside MM so the library follows.
6. **Analyse the moved tracks in Serato** for BPM and key, then run Mako's Local scan.

Don't run Organize on tracks already in Supercrates. 130 of them have a Grouping that differs from their folder, so they would move.

### Check for duplicates

Open the **Downloads + Supercrates** collection, then **Files to Edit > Duplicate Titles/Artists**. Show the **Path**, **Length** and **Bitrate** columns and sort by **Title**, so copies sit next to each other. Look only at pairs where one path is in `0_READY` or the downloads folder.

| Compare | Meaning | Do |
|---------|---------|----|
| Lengths within 5 seconds | Same version | Keep one copy, using the rule below |
| Lengths further apart | Probably a different mix or edit | Keep both. Put the mix name in the download's Title so the file names differ |

**Which copy to keep**, when it's the same version:

1. Keep the Supercrates copy, unless the download is clearly better.
2. "Clearly better" means FLAC against MP3 or M4A, or a bitrate at least 64 kbps higher in the same kind of file.
3. If you keep the Supercrates copy, delete the download. If you keep the download, delete the Supercrates copy before you organize.

A tie goes to the Supercrates copy because Serato has already analysed it and Mako may have a match confirmed against it. A replacement is a new file to both, so it needs analysing and may need its match confirming again.

The 5 seconds is the figure Mako's matching uses (`LENGTH_AGREES_SECONDS` in `src/services/trackMatchingEngine.ts`).

**What it won't catch.** The check needs the same artist and title text. In the current downloads it misses:

* `Twilight's Last Gleaming`, because the Supercrates copy has a curly apostrophe
* `Yesterday's Colours`, because the Supercrates copy has "(2015 Master)" in its title
* `I Like To Move It (Erick More Club Mix)`, because the Supercrates copy has a featured artist and quotes round "More"

It also won't show other mixes whose titles name the mix. For those, search the title in MM.

**Don't use** these two for this job:

* **Duplicate Titles** ignores the artist, so it's mostly noise.
* **Duplicate Content** compares audio hashes or fingerprints, not artist and title. It needs **Analyze files for duplicates**, which is off here and slows scans down.

**What to expect.** This count used the files' tags, outside MM, with all 92 downloads:

| Compared against | Downloads that match | Length within 5 s |
|------------------|----------------------|-------------------|
| Supercrates | 6 | 2 |
| The whole library | 14 | 8 |

The 8 extra matches are six tracks by The Shins and two by St Germain. Their other copies are in `C:\Supercollection`.

### Turn on automatic organizing later

Leave it off until a few weeks of downloads have gone through cleanly by hand. Then, in **Tools > Options > Library > Auto-Organize**:

1. **New** rule. Tick only the **Ready for Supercrates** playlist as the criteria, and use the same mask.
2. Make sure it's the only rule.
3. Tick **Automatically organize files (during scans or edits)** and **Delete emptied folders**.

Before you do:

* **It skips steps 4 and 5 above.** Mako Clean puts a track in `0_READY`, so it would move on before the duplicate check and before you read **New Path**.
* **Never use "Grouping is not empty" alone as the criteria.** It would cover `C:\Supercollection` too.

### Still to confirm in the app

| Question | How to tell |
|----------|-------------|
| Does the duplicate view look only inside the collection? | If it lists a track with no partner, the partner is outside the collection and MM is checking the whole library |

---

## Library database

From MAK-196. MM keeps its library in a SQLite file, `%APPDATA%\MediaMonkey5\MM5.DB`. `python/mm5_db_report.py` reports on it without opening any audio files.

```bash
python python/mm5_db_report.py "%APPDATA%\MediaMonkey5\MM_<date>.zip"
```

That is Command Prompt syntax; in PowerShell use `$env:APPDATA`. The zip is one of MM's own backups, so MM can stay open, but the report is only as recent as the backup. For current data, close MM, copy `MM5.DB` and pass the copy. The script refuses the live file and never writes.

**Reading it yourself:**

* Tracks are in `Songs`. Text columns use MM's `IUNICODE` collation, so register one first (`conn.create_collation`), or queries that compare text fail.
* `SongPath` has no drive letter (`:\Supercrates\...`). The drive is `Medias.DriveLetter`, a number with 0 for A.
* `SongLength` is in milliseconds and `Bitrate` in bits per second.
* `PRAGMA quick_check` and the `SongsText` search table need MM's own tokenizer, so they fail outside MM.

**What it has**, from the backup of 31 December 2026 (39,906 tracks, 8,972 in Supercrates):

| Mako needs | Column | Tracks with a value |
|---|---|---|
| Path | `SongPath` | 100% |
| Artist | `Artist` | 100% |
| Title | `SongTitle` | 100% |
| Album | `Album` | 93.0% |
| Genre | `Genre` | 88.1% |
| Grouping | `GroupDesc` | 63.0% |
| Album Artist | `AlbumArtist` | 96.0% |
| Bitrate | `Bitrate` | 100% |
| Duration | `SongLength` | 100% |

| Report | Tracks |
|---|---|
| In Supercrates with a blank Grouping | 1 |
| Grouping doesn't match the Supercrates folder | 130, of which 107 are in `House` with Grouping Electronic |
| Album Artist starts with "Mixed by" | 14 |

**Is it accurate?** Yes, on this library. In a random sample of 1,500 Supercrates files, Grouping, genre, artist and title all matched the file's own tags, and every Supercrates track in the database exists on disk. MM only sees other tools' edits after a rescan (check 5), so that could change.

**Is it faster?** Reading and checking the whole library takes 0.2 seconds. Mako's Local scan has to read every byte of every file: about 4 minutes for Supercrates (70 GB). That is an estimate, from running Mako's fingerprint code in Node on 1,181 files (305 MB/s). A real scan in the browser takes longer, because it also loads and saves rows.

**Recommendation: don't build an import into Mako.**

* **It can't identify files the way Mako does.** Mako keys each row on a hash of the audio, so matches survive tag edits ([CLAUDE.md](../../CLAUDE.md), Local File Identity). The database has no such hash, so an import would still have to read the files, or fall back to paths.
* **It saves minutes, not hours,** on a scan that only runs after a batch of downloads.
* **It adds upkeep.** The browser would need a SQLite reader, a fresh copy of the database each time, and changes whenever MM changes its schema.

Keep the script for checks like the ones above, where it's far quicker than reading tags. Look again if Local scans become slow enough to put you off running them.

---

## What this means for the Phase 2 and 3 issues

A first read, to help with the human review step. You decide each one.

* **MAK-197 (add-on with preview and apply):** possible as planned. Menu action on the selected tracks, `commitAsync()` to save. A Grouping edit in MM keeps Serato's BPM and key (check 4).
* **MAK-199 (Grouping from the map):** possible. Write `track.groupDesc`. Read the map with `loadTextFromFileAsync`. Split `track.genre` on `"; "` before mapping. MM writes several genres as separate TCON values (check 2).
* **MAK-200 ("Mixed by" from Album Artist):** possible. Write `track.albumArtist`.
* **MAK-201 (monitored folder and Auto-Organize):** possible as planned. This install is Gold and offers "organize during scans or edits" (checks 1 and 6). The Grouping mask works, and an auto-playlist skips untagged tracks (check 6). Settings: [Download workflow](#download-workflow-monitor-check-organize). A monitored-folder scan fires `trackAdded` with the tags already read, so the add-on can run on new tracks (check 7); it must ignore its own writes (see the caution above). MM doesn't see tag edits from other tools until a rescan (check 5). If Mako Step 5 writes Grouping, rescan before MM organizes on it.
* **MAK-202 (M4A Grouping):** a Grouping set in MM's UI on an M4A reaches Mako as the SuperGenre (check 3). A write from the add-on is untested on M4A.
* **MAK-198 (duplicates):** the duplicate-content view ran with no Gold prompt (check 8d), and its code has no Gold check. The workflow uses **Duplicate Titles/Artists** instead: see [Check for duplicates](#check-for-duplicates).
* **MAK-203 (web lookup):** looking up during a scan needs Gold, which this install has (check 1). Auto-tag from web ran past the first batch with no prompt (check 8c). Canceled without a trial: too few downloads need it.

---

**See also**: [slskd Reference](slskd.md) (where downloads come from) · `python/fix_comments.py` (comment frame cleanup that stays in Python)
