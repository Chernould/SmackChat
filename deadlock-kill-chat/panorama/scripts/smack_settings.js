// SmackChat in-game settings panel (Esc menu > SmackChat).
//
// smack_config.js and each hero file's `vsChance` are the defaults. Changes made in this panel
// are layered on top and saved on this PC through $.SmackChatStorage (smack_storage.js), then
// loaded again at the start of every match. Only the changes are saved, so a default changed in
// the files still reaches everyone who never touched that setting. Without the storage page
// (offline), changes last until the match ends.
//
// The panel itself is layout/smack_settings.xml (what's in it) + styles/smack_settings.css (how
// it looks); this script loads that layout, fills in the text and wires up the buttons. Other
// scripts read settings through $.SmackChatSettings.

(() => {
    'use strict';

    const STORE_KEY = 'SmackChatSettings';
    const SAVE_KEY = 'settings';   // key in $.SmackChatStorage
    const SAVE_DELAY = 0.5;        // seconds; several quick clicks become one save
    const BUTTON_ID = 'SmackChatMenuButton';
    const PANEL_ID = 'SmackChatSettingsPanel';
    const ENSURE_RATE = 1.0; // seconds between checks that our Esc-menu button still exists

    // Used when smack_config.js is missing a key.
    const DEFAULTS = { enabled: true, debug: false, probe: false };
    const CHANCE_STEP = 10;

    // Colour of our Esc-menu button's label. The menu belongs to the game, so our CSS doesn't reach
    // it; the settings panel itself is styled in styles/smack_settings.css.
    const MENU_BUTTON_COLOR = '#f2c14e';

    const CTX = $.GetContextPanel();

    function log(message) {
        try {
            if (!$.SmackChatSettings || $.SmackChatSettings.get('debug')) $.Msg('[SmackChat settings] ' + message);
        } catch (e) {}
    }

    function valid(panel) {
        return !!(panel && (!panel.IsValid || panel.IsValid()));
    }

    function attempt(fn, fallback) {
        try {
            return fn();
        } catch (e) {
            return fallback;
        }
    }

    function childById(panel, id) {
        if (!valid(panel)) return null;
        const kids = attempt(() => panel.Children(), []) || [];
        return kids.find(k => valid(k) && k.id === id) || null;
    }

    function clamp(n, lo, hi) {
        return Math.max(lo, Math.min(hi, n));
    }

    // Sorts internal names by display name. Plain comparison on purpose: Deadlock's V8 has no ICU
    // data, so String.prototype.localeCompare throws "RangeError: Internal error. Icu error."
    function byName(a, b) {
        const x = $.SmackChatHeroes.nameOf(a).toLowerCase();
        const y = $.SmackChatHeroes.nameOf(b).toLowerCase();
        return x < y ? -1 : x > y ? 1 : 0;
    }

    // ---------------------------------------------------------------- settings store

    function getSharedStore() {
        try {
            if (typeof GameUI !== 'undefined' && GameUI.CustomUIConfig) return GameUI.CustomUIConfig();
        } catch (e) {}
        globalThis.__SmackChatFallbackStore = globalThis.__SmackChatFallbackStore || {};
        return globalThis.__SmackChatFallbackStore;
    }

    function configDefaults() {
        return Object.assign({}, DEFAULTS, $.SmackChatConfig || {});
    }

    // Kept across HUD reloads within a match through the shared store; script state resets every
    // match, and the saved copy is loaded again then.
    const shared = getSharedStore();
    const previous = shared[STORE_KEY];
    // Random rather than a counter: the counter lives in script state, which resets every match,
    // so two loads could both be "1" and mistake each other's Esc-menu panels for their own.
    const GENERATION = 'g' + Math.floor(Math.random() * 1e9) + '_' + Date.now();
    const record = {
        generation: GENERATION,
        // Only settings changed from smack_config.js: { enabled: false, ... }.
        changes: (previous && previous.changes) || {},
        // { hero_xxx: { default: 50, hero_lash: 70, hero_haze: null } } -- changes on top of the
        // hero files' vsChance; null = follow the default even if the file sets a value.
        vsChance: (previous && previous.vsChance) || {},
        loaded: !!(previous && previous.loaded),  // saved settings already merged in (this match)
        dirty: !!(previous && previous.dirty),    // changed since the last successful save
    };
    shared[STORE_KEY] = record;

    function isRetired() {
        if (!valid(CTX)) return true;
        const current = shared[STORE_KEY];
        return !current || current.generation !== GENERATION;
    }

    $.SmackChatSettings = {
        get(key) {
            return key in record.changes ? record.changes[key] : configDefaults()[key];
        },
        set(key, value) {
            if (value === configDefaults()[key]) delete record.changes[key];
            else record.changes[key] = value;
            log(key + ' = ' + JSON.stringify(value));
            scheduleSave();
        },
        // vsChance changes for one hero (read by HeroLines.effectiveVsChance).
        vsChanceOverrides(heroId) {
            return record.vsChance[heroId] || {};
        },
        setVsChance(heroId, key, value) {
            record.vsChance[heroId] = record.vsChance[heroId] || {};
            record.vsChance[heroId][key] = value;
            log(heroId + ' vsChance ' + key + ' = ' + value);
            scheduleSave();
        },
        // Back to the files' defaults, and saves that.
        reset() {
            for (const key of Object.keys(record.changes)) delete record.changes[key];
            for (const key of Object.keys(record.vsChance)) delete record.vsChance[key];
            log('reset to file defaults');
            scheduleSave();
        },
        // { load: 'loading'|'loaded'|'unavailable', save: ''|'pending'|'saving'|'saved'|'failed', detail }
        saveStatus() {
            return { load: persist.load, save: persist.save, detail: persist.detail };
        },
    };
    const S = $.SmackChatSettings;

    // ---------------------------------------------------------------- saving / loading

    const persist = {
        load: record.loaded ? 'loaded' : 'loading',
        save: '',
        detail: '',
        timer: null,
        saving: false,
        again: false,  // another save was asked for while one was in flight
    };

    // Saved data comes from the browser's storage, so check its shape before trusting it.
    function cleanSaved(text) {
        const out = { changes: {}, vsChance: {} };
        let data = null;
        try { data = JSON.parse(text); } catch (e) { return out; }
        if (!data || typeof data !== 'object') return out;
        const values = data.values && typeof data.values === 'object' ? data.values : {};
        for (const key of Object.keys(DEFAULTS)) {
            if (typeof values[key] === typeof DEFAULTS[key]) out.changes[key] = values[key];
        }
        const chances = data.vsChance && typeof data.vsChance === 'object' ? data.vsChance : {};
        for (const heroId of Object.keys(chances)) {
            const map = chances[heroId];
            if (!/^hero_\w+$/.test(heroId) || !map || typeof map !== 'object') continue;
            for (const key of Object.keys(map)) {
                const v = map[key];
                if (key !== 'default' && !/^hero_\w+$/.test(key)) continue;
                if (v !== null && !(typeof v === 'number' && v >= 0 && v <= 100)) continue;
                out.vsChance[heroId] = out.vsChance[heroId] || {};
                out.vsChance[heroId][key] = v;
            }
        }
        return out;
    }

    function snapshot() {
        return JSON.stringify({ v: 1, values: record.changes, vsChance: record.vsChance });
    }

    function refreshPanel() {
        if (valid(ui.panel) && ui.panel.visible) render();
    }

    function scheduleSave() {
        record.dirty = true;
        // Until the saved copy is loaded, saving would overwrite it; loadSaved() saves afterwards.
        if (persist.load !== 'loaded' || !$.SmackChatStorage) return;
        persist.save = 'pending';
        if (persist.timer) return;
        persist.timer = $.Schedule(SAVE_DELAY, flushSave);
    }

    function flushSave() {
        persist.timer = null;
        if (isRetired()) return;
        if (persist.saving) {
            persist.again = true;
            return;
        }
        persist.saving = true;
        persist.save = 'saving';
        record.dirty = false;
        const text = snapshot();
        $.SmackChatStorage.save(SAVE_KEY, text, error => {
            persist.saving = false;
            if (error) {
                record.dirty = true;
                persist.save = 'failed';
                persist.detail = String(error);
                log('save failed: ' + error);
            } else {
                persist.save = 'saved';
                persist.detail = '';
                log('saved ' + text);
            }
            if (persist.again) {
                persist.again = false;
                flushSave();
            }
            refreshPanel();
        });
    }

    function mergeInto(target, saved) {
        const early = Object.assign({}, target);  // changed this match before the load finished
        for (const key of Object.keys(target)) delete target[key];
        Object.assign(target, saved, early);
    }

    function loadSaved() {
        const storage = $.SmackChatStorage;
        if (!storage) {
            persist.load = 'unavailable';
            persist.detail = 'smack_storage.js is not loaded';
            return;
        }
        if (record.loaded) {
            // HUD reload within a match: memory is already up to date; finish any unsaved change.
            if (record.dirty) scheduleSave();
            return;
        }
        storage.load(SAVE_KEY, (error, value) => {
            if (isRetired()) return;
            if (error) {
                persist.load = 'unavailable';
                persist.detail = String(error);
                log('could not load saved settings: ' + error);
                refreshPanel();
                return;
            }
            const saved = cleanSaved(value || '{}');
            mergeInto(record.changes, saved.changes);
            for (const heroId of Object.keys(saved.vsChance)) {
                record.vsChance[heroId] = record.vsChance[heroId] || {};
                mergeInto(record.vsChance[heroId], saved.vsChance[heroId]);
            }
            record.loaded = true;
            persist.load = 'loaded';
            log('loaded saved settings: ' + (value || '(nothing saved yet)'));
            if (record.dirty) scheduleSave();
            refreshPanel();
        });
    }

    // ---------------------------------------------------------------- panel layout
    //
    // The panel's elements live in layout/smack_settings.xml and its look in
    // styles/smack_settings.css. This script only loads that layout, fills in text, switches
    // classes (listed at the top of the XML) and wires up the buttons.

    // Tried in order until one loads. The first is the usual Source 2 form.
    const LAYOUT_PATHS = [
        'file://{resources}/layout/smack_settings.xml',
        's2r://panorama/layout/smack_settings.vxml_c',
    ];

    function find(root, id) {
        if (!valid(root)) return null;
        const found = attempt(() => root.FindChildTraverse(id), null);
        return valid(found) ? found : null;
    }

    function setClass(panel, name, on) {
        if (!valid(panel)) return;
        attempt(() => panel.SetHasClass(name, !!on));
    }

    function show(panel, on) {
        setClass(panel, 'Hidden', !on);
    }

    function setText(panel, text) {
        if (valid(panel)) panel.text = text;
    }

    // Text of a button's first Label.
    function setButtonText(button, text) {
        if (!valid(button)) return;
        const kids = attempt(() => button.Children(), []) || [];
        const label = kids.find(k => valid(k) && k.paneltype === 'Label') || kids[0];
        setText(label, text);
    }

    function onClick(panel, fn) {
        if (!valid(panel)) return;
        const handler = () => {
            try {
                fn();
            } catch (e) {
                log('click handler threw: ' + e);
            }
        };
        try {
            panel.SetPanelEvent('onactivate', handler);
        } catch (e) {
            attempt(() => $.RegisterEventHandler('Activated', panel, handler));
        }
    }

    // Stand-ins for the XML snippets, used only if BLoadLayoutSnippet can't find them (not yet
    // known in-game whether snippets resolve for panels made from this script). Keep them in step
    // with the <snippets> in smack_settings.xml: same ids and classes.
    function addClasses(panel, classes) {
        for (const c of classes.split(' ')) if (c) attempt(() => panel.AddClass(c));
    }
    function addLabel(parent, id, classes, text) {
        const label = $.CreatePanel('Label', parent, id);
        addClasses(label, classes);
        label.text = text || '';
        return label;
    }
    function addButton(parent, id, classes, text) {
        const button = $.CreatePanel('Button', parent, id);
        addClasses(button, classes);
        addLabel(button, '', '', text);
        return button;
    }
    const SNIPPET_FALLBACKS = {
        SmackEnemyRow: {
            classes: 'SmackRow SmackEnemyRow',
            build(p) {
                addLabel(p, 'EnemyName', 'SmackRowName');
                addButton(p, 'Minus', 'SmackButton SmackStep', '-');
                addLabel(p, 'Value', 'SmackValue');
                addButton(p, 'Plus', 'SmackButton SmackStep', '+');
                addButton(p, 'UseDefault', 'SmackButton SmackWide', 'Use default');
                addLabel(p, 'DefaultTag', 'SmackDefaultTag', 'default');
                addButton(p, 'Preview', 'SmackButton', 'Preview');
            },
        },
        SmackEnemyNoLines: { classes: 'SmackEnemyNoLines', build() {} },
        SmackHeroPick: {
            classes: 'SmackButton SmackHeroPick',
            build(p) { addLabel(p, 'HeroPickName', ''); },
        },
    };

    // Makes a panel of `type` under `parent` from snippet `name` in smack_settings.xml.
    function fromSnippet(type, parent, name) {
        const panel = $.CreatePanel(type, parent, '');
        if (attempt(() => panel.BLoadLayoutSnippet(name), false)) return panel;
        if (!ui.snippetWarned) {
            log('snippet ' + name + ' not found, using the built-in copy');
            ui.snippetWarned = true;
        }
        const fallback = SNIPPET_FALLBACKS[name];
        addClasses(panel, fallback.classes);
        fallback.build(panel);
        return panel;
    }

    // ---------------------------------------------------------------- panel content

    const ui = { panel: null, preview: '', heroNote: '', confirmReset: false, snippetWarned: false };
    const el = id => find(ui.panel, id);

    // One line at the top of the panel saying whether changes are being kept.
    function renderSaveStatus() {
        const p = S.saveStatus();
        let text = 'Saved on this PC -- kept for future matches.';
        let state = 'Good';
        if (p.load === 'loading') {
            text = 'Loading your saved settings...';
            state = 'Busy';
        } else if (p.load === 'unavailable') {
            text = 'Saving is unavailable (' + p.detail + '). Changes last until this match ends.';
            state = 'Bad';
        } else if (p.save === 'pending' || p.save === 'saving') {
            text = 'Saving...';
            state = 'Busy';
        } else if (p.save === 'failed') {
            text = 'Last save failed (' + p.detail + '). It will try again on your next change.';
            state = 'Bad';
        }
        const label = el('SaveStatus');
        setText(label, text);
        for (const s of ['Good', 'Busy', 'Bad']) setClass(label, s, s === state);
    }

    function previewText(hero, victim) {
        const line = hero.pick(victim, { preview: true });
        if (!line) return 'No lines to preview.';
        const special = victim && hero.hasLinesVs(victim) && hero.vsHero[victim].indexOf(line) !== -1;
        const kind = special ? $.SmackChatHeroes.nameOf(victim) + ' line' : 'general line';
        return 'Preview (' + kind + '): ' + line;
    }

    // Toggle button id in the XML -> setting key.
    const TOGGLES = { EnabledToggle: 'enabled', DebugToggle: 'debug', ProbeToggle: 'probe' };

    function renderGeneral() {
        for (const id of Object.keys(TOGGLES)) {
            const on = !!S.get(TOGGLES[id]);
            const button = el(id);
            setButtonText(button, on ? 'ON' : 'OFF');
            setClass(button, 'On', on);
            setClass(button, 'Off', !on);
        }
    }

    const HOW_TEXT = {
        'shop': 'from the shop',
        'shop+top bar': 'from the shop + your top-bar portrait',
        'shop newest': 'newest hero on the shop',
        'top bar': 'from your top-bar portrait',
        'picked in panel': 'picked by you',
        'none': 'not found',
    };

    // "Your hero", and a manual pick when the HUD points at more than one hero.
    function renderHero(info) {
        show(el('HeroSection'), !!info);
        if (!info) return;
        const registry = $.SmackChatHeroes;
        const name = info.hero ? info.hero.name : 'none (no lines for this hero, or not detected)';
        const heroName = el('HeroName');
        setText(heroName, name + ' -- ' + (HOW_TEXT[info.how] || info.how));
        setClass(heroName, 'Missing', !info.hero);

        const note = el('HeroNote');
        setText(note, ui.heroNote);
        show(note, !!ui.heroNote);

        const many = info.candidates.length > 1;
        show(el('HeroPickHint'), many);
        const picks = el('HeroPicks');
        show(picks, many);
        if (!valid(picks)) return;
        attempt(() => picks.RemoveAndDeleteChildren());
        if (!many) return;
        for (const id of info.candidates.slice().sort(byName)) {
            const button = fromSnippet('Button', picks, 'SmackHeroPick');
            setText(find(button, 'HeroPickName'), registry.nameOf(id));
            setClass(button, 'Current', info.hero && info.hero.id === id);
            onClick(button, () => {
                registry.pinLocal(id);
                ui.heroNote = 'Using ' + registry.nameOf(id) + ' until you swap hero again.';
                log('hero picked by hand: ' + id);
                render();
            });
        }
    }

    function defaultChance(hero) {
        const c = hero.effectiveVsChance();
        return typeof c.default === 'number' ? c.default : 100;
    }

    function renderWeights(hero) {
        const registry = $.SmackChatHeroes;
        setText(el('WeightsHeading'), hero ? 'Hero-specific lines -- playing as ' + hero.name : 'Hero-specific lines');
        show(el('NoHeroNote'), !hero);
        show(el('WeightsBody'), !!hero);
        const list = el('EnemyList');
        attempt(() => list.RemoveAndDeleteChildren());
        if (!hero) return;

        setText(el('DefaultValue'), defaultChance(hero) + '%');

        let victims = registry.enemies();
        let source = "this match's enemies";
        if (!victims.length) {
            // Top bar unreadable (or no match yet): offer every hero this hero has lines for.
            victims = Object.keys(hero.vsHero).filter(v => hero.hasLinesVs(v));
            source = 'every hero with lines (enemy team not found)';
        }
        setText(el('EnemySource'), 'Per enemy -- ' + source + ':');
        const empty = el('NoEnemyLinesNote');
        setText(empty, hero.name + ' has no hero-specific lines yet.');
        show(empty, !victims.length);
        if (!valid(list)) return;

        const step = (victim, delta) => () => {
            S.setVsChance(hero.id, victim, clamp(hero.chanceVs(victim) + delta, 0, 100));
            render();
        };
        victims.sort(byName);
        for (const victim of victims) {
            const name = registry.nameOf(victim);
            if (!hero.hasLinesVs(victim)) {
                const label = fromSnippet('Label', list, 'SmackEnemyNoLines');
                label.text = name + ' -- no specific lines, always general';
                continue;
            }
            const row = fromSnippet('Panel', list, 'SmackEnemyRow');
            const own = hero.hasOwnChance(victim);
            setClass(row, 'OwnValue', own);
            setText(find(row, 'EnemyName'), name + ' (' + hero.vsHero[victim].length + ' lines)');
            setText(find(row, 'Value'), hero.chanceVs(victim) + '%');
            onClick(find(row, 'Minus'), step(victim, -CHANCE_STEP));
            onClick(find(row, 'Plus'), step(victim, CHANCE_STEP));
            // null drops the value (also one from the hero file) so it follows the default.
            const useDefault = find(row, 'UseDefault');
            show(useDefault, own);
            onClick(useDefault, () => {
                S.setVsChance(hero.id, victim, null);
                render();
            });
            show(find(row, 'DefaultTag'), !own);
            onClick(find(row, 'Preview'), () => {
                ui.preview = previewText(hero, victim);
                render();
            });
        }
    }

    function currentHero() {
        const info = $.SmackChatHeroes ? $.SmackChatHeroes.localInfo() : null;
        return info ? info.hero : null;
    }

    function render() {
        if (!valid(ui.panel) || !ui.panel.__smackChatLoaded) return;
        const info = $.SmackChatHeroes ? $.SmackChatHeroes.localInfo() : null;

        renderSaveStatus();
        renderGeneral();
        renderHero(info);
        renderWeights(info ? info.hero : null);

        const preview = el('PreviewText');
        setText(preview, ui.preview);
        show(preview, !!ui.preview);

        const reset = el('ResetButton');
        setButtonText(reset, ui.confirmReset ? 'Click again to reset everything' : 'Reset to defaults');
        setClass(reset, 'Confirm', ui.confirmReset);
    }

    // Buttons that are always there; wired once when the layout loads.
    function wireStaticButtons() {
        for (const id of Object.keys(TOGGLES)) {
            const key = TOGGLES[id];
            onClick(el(id), () => {
                S.set(key, !S.get(key));
                render();
            });
        }
        onClick(el('RefreshHeroButton'), () => {
            const registry = $.SmackChatHeroes;
            const before = currentHero();
            const beforeId = before ? before.id : null;
            const after = registry.refreshLocal();
            const now = after.hero ? after.hero.name : 'none';
            ui.heroNote = (after.hero ? after.hero.id : null) === beforeId
                ? 'Refreshed -- still ' + now + '.' : 'Refreshed -- now ' + now + '.';
            log('refresh hero: ' + beforeId + ' -> ' + (after.hero ? after.hero.id : null) + ' (' + after.how +
                ') shopClasses=[' + after.shopIds.join(',') + '] topBar=' + after.topBarId);
            render();
        });
        const stepDefault = delta => () => {
            const hero = currentHero();
            if (!hero) return;
            S.setVsChance(hero.id, 'default', clamp(defaultChance(hero) + delta, 0, 100));
            render();
        };
        onClick(el('DefaultMinus'), stepDefault(-CHANCE_STEP));
        onClick(el('DefaultPlus'), stepDefault(CHANCE_STEP));
        onClick(el('PreviewGeneralButton'), () => {
            const hero = currentHero();
            ui.preview = hero ? previewText(hero, null) : 'Pick a hero first.';
            render();
        });
        // Two clicks: this wipes every saved change, for every hero.
        onClick(el('ResetButton'), () => {
            if (!ui.confirmReset) {
                ui.confirmReset = true;
            } else {
                S.reset();
                ui.confirmReset = false;
                ui.preview = 'All settings are back to the defaults.';
            }
            render();
        });
        onClick(el('CloseButton'), () => { ui.panel.visible = false; });
    }

    function loadLayout(panel) {
        for (const path of LAYOUT_PATHS) {
            const ok = attempt(() => panel.BLoadLayout(path, false, false), false);
            // A layout that "loads" but is empty means the path didn't really resolve.
            if (ok && find(panel, 'SaveStatus')) {
                log('layout loaded from ' + path);
                return true;
            }
            log('layout not loaded from ' + path);
        }
        return false;
    }

    // Shown instead of the panel if the layout file is missing from the VPK.
    function showLayoutError(panel) {
        const s = panel.style;
        s.horizontalAlign = 'center';
        s.verticalAlign = 'center';
        s.flowChildren = 'down';
        s.backgroundColor = '#14110df2';
        s.padding = '20px';
        s.zIndex = '100';
        const label = $.CreatePanel('Label', panel, '');
        label.text = 'SmackChat: the settings layout (smack_settings.xml) did not load. Rebuild the mod with tools/build.ps1.';
        label.style.color = '#d9725b';
        label.style.fontSize = '18px';
    }

    function buildPanel(menu) {
        const panel = $.CreatePanel('Panel', menu, PANEL_ID);
        panel.__smackChatGeneration = GENERATION;
        ui.panel = panel;
        ui.snippetWarned = false;
        if (loadLayout(panel)) {
            panel.__smackChatLoaded = true;
            wireStaticButtons();
        } else {
            showLayoutError(panel);
        }
        log('panel built');
        return panel;
    }

    function togglePanel() {
        const menu = $.ModHudLookup.find('EscapeMenu');
        if (!valid(menu)) {
            log('EscapeMenu not found, cannot open panel');
            return;
        }
        let panel = childById(menu, PANEL_ID);
        if (panel && panel.__smackChatGeneration !== GENERATION) {
            attempt(() => panel.DeleteAsync(0));
            panel = null;
        }
        if (!panel) panel = buildPanel(menu);
        else panel.visible = !panel.visible;
        ui.panel = panel;
        // Re-read hero and enemies every time it opens; they change after the panel is built.
        if (panel.visible) {
            ui.preview = '';
            ui.heroNote = '';
            ui.confirmReset = false;
            render();
        }
    }

    // ---------------------------------------------------------------- Esc menu button

    function ensureButton() {
        const sub = $.ModHudLookup.find('SubOptions');
        if (!valid(sub)) return false;

        const existing = childById(sub, BUTTON_ID);
        if (existing && existing.__smackChatGeneration === GENERATION) return true;
        // A button from an earlier HUD load points at that load's (dead) script; replace it.
        if (existing) attempt(() => existing.DeleteAsync(0));

        const button = $.CreatePanel('Button', sub, BUTTON_ID);
        button.__smackChatGeneration = GENERATION;
        attempt(() => button.AddClass('nav_menu_item'));
        attempt(() => button.AddClass('minor'));
        button.style.marginTop = '6px';
        button.style.marginBottom = '6px';
        const label = $.CreatePanel('Label', button, '');
        label.text = 'SmackChat';
        attempt(() => label.AddClass('menuButtonLabel'));
        label.style.color = MENU_BUTTON_COLOR;
        onClick(button, togglePanel);

        const quit = childById(sub, 'quit');
        if (quit) attempt(() => sub.MoveChildBefore(button, quit));
        log('Esc menu button added (generation ' + GENERATION + ')');
        return true;
    }

    let reportedMissing = false;
    function ensureLoop() {
        if (isRetired()) {
            log('retired (generation ' + GENERATION + ')');
            return;
        }
        let ok = false;
        try {
            ok = ensureButton();
        } catch (e) {
            log('ensureButton threw: ' + e);
        }
        if (!ok && !reportedMissing) {
            log('Esc menu SubOptions not found yet, will keep checking');
            reportedMissing = true;
        }
        $.Schedule(ENSURE_RATE, ensureLoop);
    }

    log('loaded (generation ' + GENERATION + ')');
    loadSaved();
    ensureLoop();
})();
