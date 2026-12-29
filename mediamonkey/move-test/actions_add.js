/*
 * Mako Move Test (MAK-246). Temporary: delete this folder once MAK-248 is built.
 *
 * Calls app.trackOperation.autoOrganize the way dialogs\dlgAutoorganize.js does, on
 * the selected tracks, and logs what happens to each one. It refuses any track that
 * isn't inside a folder named mako-move-test\source, so it can't touch the library.
 * Log: mako-move-test\move-test-log.txt
 */
(function () {
    var MARKER = '\\mako-move-test\\source\\';
    var WAIT_MS = 30000;
    var POLL_MS = 500;

    function say(text) {
        messageDlg(text, 'Information', ['btnOK'], { defaultButton: 'btnOK' }, function () { });
    }

    function collect(list) {
        return new Promise(function (resolve) {
            var found = [];
            listAsyncForEach(list, function (track, next) {
                found.push(track);
                next();
            }, function () { resolve(found); });
        });
    }

    async function run() {
        var list = uitools.getSelectedTracklist();
        await list.whenLoaded();
        var tracks = await collect(list);
        if (!tracks.length)
            return say('Select the test tracks first.');

        var outside = tracks.filter(function (t) { return t.path.toLowerCase().indexOf(MARKER) < 0; });
        if (outside.length)
            return say('Stopped: ' + outside.length + ' selected track(s) are not in mako-move-test\\source. Nothing was moved.');

        var first = tracks[0].path;
        var base = first.substring(0, first.toLowerCase().indexOf(MARKER)) + '\\mako-move-test\\';
        var started = Date.now();
        var log = ['Mako Move Test, ' + new Date().toISOString()];
        var note = function (text) { log.push('[' + (Date.now() - started) + ' ms] ' + text); };

        var items = tracks.map(function (track) {
            var from = track.path;
            var name = from.split('\\').pop();
            return { track: track, id: track.id, from: from, to: base + 'moved\\' + (/^exists/i.test(name) ? 'existing folder' : 'new folder') + '\\' + name, doneAt: null };
        });

        var moving = app.utils.createTracklist();
        var names = newStringList();
        for (var i = 0; i < items.length; i++) {
            note('before: id=' + items[i].id + ' ' + items[i].from + ' -> ' + items[i].to +
                ' | destination exists: ' + await app.filesystem.fileExistsAsync(items[i].to));
            moving.add(items[i].track);
            names.add(items[i].to);
        }

        try {
            var result = app.trackOperation.autoOrganize(moving, names, true, false, true);
            note('returned: ' + typeof result + ', has then: ' + !!(result && typeof result.then === 'function') +
                ', has whenFinished: ' + !!(result && typeof result.whenFinished === 'function'));
            if (result && typeof result.then === 'function')
                result.then(function (v) { note('promise resolved: ' + v); }, function (e) { note('promise rejected: ' + e); });
        } catch (err) {
            note('threw: ' + (err && err.message || err));
        }

        while (Date.now() - started < WAIT_MS && items.some(function (it) { return it.doneAt === null; })) {
            await new Promise(function (resolve) { setTimeout(resolve, POLL_MS); });
            items.forEach(function (it) {
                if (it.doneAt === null && it.track.path !== it.from) {
                    it.doneAt = Date.now() - started;
                    note('path changed: id=' + it.track.id + ' ' + it.track.path);
                }
            });
        }

        for (var j = 0; j < items.length; j++) {
            var it = items[j];
            note('after: id ' + it.id + ' -> ' + it.track.id + ' | track.path: ' + it.track.path +
                ' | old file exists: ' + await app.filesystem.fileExistsAsync(it.from) +
                ' | new file exists: ' + await app.filesystem.fileExistsAsync(it.to));
        }
        await app.filesystem.saveTextToFileAsync(base + 'move-test-log.txt', log.join('\r\n'));
        say('Finished. The log is ' + base + 'move-test-log.txt');
    }

    actions.makoMoveTest = {
        title: 'Mako: Move test (copies only)',
        disabled: uitools.notMediaListSelected,
        visible: uitools.getCanEdit,
        execute: function () {
            run().catch(function (err) { say('Move test stopped: ' + (err && err.message || err)); });
        }
    };

    window._menuItems.editTags.action.submenu.push({ action: actions.makoMoveTest, order: 95, grouporder: 10 });
})();
