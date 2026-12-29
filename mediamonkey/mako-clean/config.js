/*
 * Mako Clean settings page (Tools > Addons). Same shape as MediaMonkey's
 * output-now-playing-to-file add-on: window.configInfo with load and save.
 * The key must match SETTINGS_KEY in src/actions_add.ts.
 */

// Keep in step with DEFAULT_FOLDERS in src/core/settings.ts.
var DEFAULTS = {
    mapPath: '',
    downloadsFolder: 'C:\\Supercollection\\99_TO_BE_CLEANED\\Soulseek Downloads\\complete',
    supercratesReady: 'C:\\Supercrates\\0_READY',
    supercollectionReady: 'C:\\Supercollection\\0_READY'
};

function readSettings() {
    return Object.assign({}, DEFAULTS, app.getValue('makoClean_settings', {}));
}

window.configInfo = {

    load: function (panel, addon) {
        var UI = getAllUIElements(panel);
        var settings = readSettings();

        UI.editMapPath.controlClass.value = settings.mapPath || '';
        UI.editDownloads.controlClass.value = settings.downloadsFolder;
        UI.editSupercrates.controlClass.value = settings.supercratesReady;
        UI.editSupercollection.controlClass.value = settings.supercollectionReady;

        app.listen(UI.btnBrowseMap, 'click', function () {
            app.utils.dialogOpenFile('', 'json', 'JSON file (*.json)|*.json|All files (*.*)|*.*', 'Select the Mako genre map').then(function (filename) {
                if (filename)
                    UI.editMapPath.controlClass.value = filename;
            });
        });
    },

    save: function (panel, addon) {
        var UI = getAllUIElements(panel);
        var text = function (edit) { return String(edit.controlClass.value || '').trim(); };
        app.setValue('makoClean_settings', {
            mapPath: text(UI.editMapPath),
            downloadsFolder: text(UI.editDownloads),
            supercratesReady: text(UI.editSupercrates),
            supercollectionReady: text(UI.editSupercollection)
        });
    }
};
