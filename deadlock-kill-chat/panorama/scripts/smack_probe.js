// SmackChat objective probe -- DEBUG ONLY, never sends anything.
//
// Logs what the stock HUD exposes about objectives so we can decide how to build objective
// lines. Runs only while setting `probe` is on (off by default; separate from `debug` because
// it does extra HUD work, e.g. a whole-HUD name search, that can stutter). Read the console for
// "[SmackChat probe] ...".
//
// Watches (all from the decompiled stock layouts, none confirmed in-game yet):
//   1. CitadelObjectivesMap#ObjectivesMap (citadel_hud_top_bar.xml): one icon per objective,
//      #Team1Tier1_1..4 (Guardians), #Team1Tier2_1..4 (Walkers), #Team1Titan (Patron),
//      #Team1Core, same for Team2. Stock CSS styles `.Alive` icons, so losing `Alive` should
//      mean "destroyed". Ancestor classes Team1IsFriend / Team2IsFriend say which side is ours.
//   2. HudDataFeed#DataFeed > #EventFeed: CitadelHudTeamMsg panels (team events, `IsPositive`).
//   3. CitadelHudGameAnnouncements > #ToastManager: big announcement toasts.
//   4. #damageImpactInfo: every damage-impact panel whose class set changes (does an objective
//      last hit show up here?).
// Each logs a snapshot on first sight and every change after that.
//
// Round 2 (after the first in-game run showed CitadelHudBossKilled#BossDied panels naming the
// player who took the objective):
//   - every line starts with t=<seconds since load>, to put events in order;
//   - one grep-able "OBJECTIVE KILL ..." line per objective event (feed panel or map icon);
//   - feed objective panels get a full tree dump (types, ids, classes, dialog variables);
//   - name hunt: the first time a player name shows up in an objective panel, search the whole
//     HUD once for other labels with that name and log where they are (to find where the local
//     player's name can be read);
//   - the local player's top-bar portrait gets a dialog-variable dump once.

(() => {
    'use strict';

    const POLL = 0.25;              // seconds between checks
    const SNAPSHOT_EVERY = 240;     // ticks between full objective snapshots (~60s)
    const STORE_KEY = 'SmackChatProbe';

    const ICON_IDS = [];
    for (const team of ['Team1', 'Team2']) {
        ICON_IDS.push(team + 'Core', team + 'Titan');
        for (let i = 1; i <= 4; i += 1) ICON_IDS.push(team + 'Tier2_' + i, team + 'Tier1_' + i);
    }

    // Classes we test with BHasClass (Panorama has no "list classes" call we know of).
    const ICON_CLASSES = ['Alive', 'Dead', 'Destroyed', 'Killed', 'Team1', 'Team2', 'Tier1', 'Tier2',
        'Titan', 'Core', 'Icon', 'Vulnerable', 'Invulnerable', 'Invulnerability', 'UnderAttack',
        'Attacked', 'Damaged', 'Active', 'Inactive', 'Hidden', 'Shielded', 'Shield', 'Phase1', 'Phase2',
        'FirstPhase', 'FinalPhase', 'Friendly', 'Enemy'];
    const ANCESTOR_CLASSES = ['Team1IsFriend', 'Team2IsFriend', 'Team1IsEnemy', 'Team2IsEnemy',
        'ThreeLane', 'FourLane', 'LiveGame', 'MatchComplete', 'FeaturedMatch', 'HudCore'];
    const FEED_CLASSES = ['IsPositive', 'IsNegative', 'Positive', 'Negative', 'Friendly', 'Enemy',
        'Objective', 'ObjectiveContent', 'GenericAnnouncement', 'CorruptedItemShopSpawn',
        'CommsBanAnnouncement', 'LevelUpItem', 'MidBoss', 'Guardian', 'Walker', 'Patron', 'Titan',
        'Shrine', 'Rejuvenator', 'Team1', 'Team2', 'hidden', 'Hidden', 'Show', 'Visible'];
    const IMPACT_CLASSES = ['killed', 'assist', 'damageImpactInstance', 'hero', 'npc', 'objective',
        'boss', 'trooper', 'building', 'guardian', 'walker', 'titan', 'midboss', 'neutral', 'show',
        'visible', 'fadeout', 'hidden'];

    // Feed panel types that carry objective events (seen in-game 2026-11-27).
    const EVENT_TYPES = ['CitadelHudBossKilled', 'CitadelHudInfoFeed'];
    // Wide guess list for objective event panels and their children.
    const EVENT_CLASSES = ['IsPositive', 'IsNegative', 'Positive', 'Negative', 'Friendly', 'Enemy',
        'Ally', 'Allied', 'IsFriendly', 'IsEnemy', 'FriendlyTeam', 'EnemyTeam', 'LocalPlayer',
        'IsLocalPlayer', 'Local', 'Self', 'Mine', 'Team1', 'Team2', 'TeamAmber', 'TeamSapphire',
        'Amber', 'Sapphire', 'Stolen', 'IsStolen', 'Steal', 'Guardian', 'Walker', 'Patron', 'Titan',
        'Shrine', 'BaseGuardian', 'BaseGuardians', 'Barracks', 'MidBoss', 'Rift', 'Koth', 'PlayerName',
        'KillerName', 'BossName', 'ObjectiveName', 'Title', 'SubText', 'messageMain', 'subText',
        'Header', 'Name', 'Icon', 'hidden', 'Hidden'];
    // Dialog variables to try with $.Localize('{s:name}', panel).
    const DIALOG_VARS = ['player_name', 'killer_name', 'persona_name', 'personaname', 'name',
        'hero_name', 'boss_name', 'objective_name', 'event_message', 'sub_text', 'team_name',
        'attacker_name', 'victim_name', 'steal_text', 'lane', 'lane_name', 'title_string',
        'description_string', 'player_slot', 'team', 'account_id', 'steamid'];

    const START = Date.now();
    const CTX = $.GetContextPanel();
    const store = (globalThis.__SmackChatFallbackStore = globalThis.__SmackChatFallbackStore || {});
    const GENERATION = 'p' + Math.floor(Math.random() * 1e9) + '_' + Date.now();
    store[STORE_KEY] = GENERATION;

    const SEEN = '__smackProbeSig';
    const S = { tick: 0, map: null, feed: null, toasts: null, impact: null, iconSigs: {},
        ancestorSig: null, methodsLogged: false, searchedMap: false, searchedFeed: false,
        searchedToasts: false, huntedNames: {}, eventMembersLogged: false, localDumped: false,
        friendTeam: null };

    function probeOn() {
        try {
            if ($.SmackChatSettings) return !!$.SmackChatSettings.get('probe');
            if ($.SmackChatConfig) return !!$.SmackChatConfig.probe;
        } catch (e) {}
        return false;
    }

    function log(msg) {
        const t = ((Date.now() - START) / 1000).toFixed(1);
        try { $.Msg('[SmackChat probe] t=' + t + ' ' + msg); } catch (e) {}
    }

    function valid(p) {
        try { return !!(p && (!p.IsValid || p.IsValid())); } catch (e) { return false; }
    }

    function probe(fn) {
        try { return fn(); } catch (e) { return undefined; }
    }

    function classesOf(panel, list) {
        return list.filter(c => probe(() => panel.BHasClass(c)));
    }

    function kids(panel) {
        return (valid(panel) && probe(() => panel.Children())) || [];
    }

    function hud() {
        return probe(() => $.ModHudLookup.find('Hud'));
    }

    // One-off deep search from Hud; cached by the callers, never repeated every tick.
    function deepFind(id) {
        const root = hud();
        const found = valid(root) ? probe(() => root.FindChildTraverse(id)) : null;
        return valid(found) ? found : null;
    }

    // All Label texts under a panel (depth-limited), joined.
    function texts(panel, depth) {
        const out = [];
        const walk = (p, d) => {
            if (!valid(p) || d > depth) return;
            if (probe(() => p.paneltype) === 'Label') {
                const t = probe(() => String(p.text || '').replace(/\s+/g, ' ').trim());
                if (t) out.push((probe(() => p.id) || '') + '="' + t + '"');
            }
            for (const k of kids(p)) walk(k, d + 1);
        };
        walk(panel, 0);
        return out.join(' ');
    }

    function describe(panel, classList) {
        return 'type=' + probe(() => panel.paneltype) + ' id=' + (probe(() => panel.id) || '-') +
            ' classes=[' + classesOf(panel, classList).join(',') + ']' +
            ' visible=' + probe(() => panel.visible) + ' children=' + kids(panel).length;
    }

    // Label texts under a panel as a plain array.
    function labelTexts(panel, depth) {
        const out = [];
        const walk = (p, d) => {
            if (!valid(p) || d > depth) return;
            if (probe(() => p.paneltype) === 'Label') {
                const t = probe(() => String(p.text || '').replace(/\s+/g, ' ').trim());
                if (t) out.push(t);
            }
            for (const k of kids(p)) walk(k, d + 1);
        };
        walk(panel, 0);
        return out;
    }

    // Dialog variables that resolve on this panel, via $.Localize's panel argument.
    function dialogVars(panel) {
        const out = [];
        for (const name of DIALOG_VARS) {
            const v = probe(() => $.Localize('{s:' + name + '}', panel));
            if (typeof v === 'string' && v && v.indexOf('{') === -1) out.push(name + '="' + v + '"');
        }
        return out.join(' ');
    }

    function nodeLine(p) {
        return (probe(() => p.paneltype) || '?') + '#' + (probe(() => p.id) || '-') +
            ' classes=[' + classesOf(p, EVENT_CLASSES).join(',') + ']' +
            (probe(() => p.paneltype) === 'Label' ? ' text="' + probe(() => p.text) + '"' : '') +
            ' vars={' + dialogVars(p) + '}';
    }

    function dumpTree(panel, label) {
        const walk = (p, d) => {
            if (!valid(p) || d > 6) return;
            log(label + ' tree ' + '  '.repeat(d) + nodeLine(p));
            for (const k of kids(p)) walk(k, d + 1);
        };
        walk(panel, 0);
    }

    // type#id.classes chain from a panel up to Hud.
    function pathOf(panel) {
        const parts = [];
        let p = panel;
        for (let i = 0; valid(p) && i < 40; i += 1) {
            const id = probe(() => p.id);
            parts.unshift((probe(() => p.paneltype) || '?') + (id ? '#' + id : ''));
            if (id === 'Hud') break;
            p = probe(() => p.GetParent());
        }
        return parts.join(' > ');
    }

    // One-off whole-HUD search for labels containing `name` (outside the feed panel itself).
    function huntName(name, exclude) {
        const key = name.toUpperCase();
        if (!key || S.huntedNames[key]) return;
        S.huntedNames[key] = true;
        const root = hud();
        if (!valid(root)) return;
        let visited = 0;
        const hits = [];
        const walk = p => {
            if (!valid(p) || visited > 30000 || hits.length >= 15 || p === exclude) return;
            visited += 1;
            const type = probe(() => p.paneltype);
            if (type === 'Label' || type === 'TextEntry') {
                const t = probe(() => String(p.text || ''));
                if (t && t.toUpperCase().indexOf(key) !== -1) hits.push(pathOf(p) + ' text="' + t + '"');
            }
            for (const k of kids(p)) walk(k);
        };
        walk(root);
        log('NAME HUNT "' + name + '": ' + hits.length + ' hit(s), ' + visited + ' panels searched');
        for (const h of hits) log('NAME HUNT hit: ' + h);
    }

    function onEventPanel(panel) {
        const type = probe(() => panel.paneltype);
        const id = probe(() => panel.id) || '-';
        const labels = labelTexts(panel, 6);
        if (!labels.length) return false; // text not filled in yet; try next tick
        log('OBJECTIVE KILL feed=' + type + '#' + id + ' labels=[' + labels.join(' | ') + ']' +
            ' classes=[' + classesOf(panel, EVENT_CLASSES).join(',') + ']');
        dumpTree(panel, type + '#' + id);
        if (!S.eventMembersLogged) {
            S.eventMembersLogged = true;
            const names = [];
            try { for (const k in panel) names.push(k); } catch (e) {}
            log('event panel members: ' + names.sort().join(','));
        }
        // BossDied: first label is the player; InfoFeed: the player is second or first.
        for (const l of labels) {
            if (!/STOLEN|SECURED|GUARDIAN|WALKER|PATRON|SHRINE|RIFT/i.test(l)) huntName(l, panel);
        }
        return true;
    }

    // Local player's top-bar portrait: classes and dialog variables, once.
    function dumpLocalPlayer() {
        if (S.localDumped) return;
        const topBar = probe(() => $.ModHudLookup.find('TopBar'));
        if (!valid(topBar)) return;
        for (const teamId of ['TeamFriendly', 'TeamEnemy']) {
            const team = probe(() => topBar.FindChildTraverse(teamId));
            const container = valid(team) ? probe(() => team.FindChildTraverse('PlayersContainer')) : null;
            for (const p of kids(container)) {
                if (!probe(() => p.BHasClass('LocalPlayer'))) continue;
                S.localDumped = true;
                log('local player portrait in ' + teamId + ': vars={' + dialogVars(p) + '} labels=[' +
                    labelTexts(p, 8).join(' | ') + ']');
                log('hud root vars={' + dialogVars(hud()) + '} context vars={' + dialogVars(CTX) + '}');
                return;
            }
        }
    }

    // ------------------------------------------------------------ 1. objectives map

    function resolveMap() {
        if (valid(S.map)) return S.map;
        const topBar = probe(() => $.ModHudLookup.find('TopBar'));
        S.map = valid(topBar) ? probe(() => topBar.FindChildTraverse('ObjectivesMap')) : null;
        if (!valid(S.map) && !S.searchedMap) {
            S.searchedMap = true;
            S.map = deepFind('ObjectivesMap');
            log('objectives map ' + (valid(S.map) ? 'found by deep search (not under TopBar)' : 'NOT FOUND anywhere'));
        }
        return valid(S.map) ? S.map : null;
    }

    function logMethodsOnce(panel) {
        if (S.methodsLogged || !valid(panel)) return;
        S.methodsLogged = true;
        const names = [];
        try { for (const k in panel) names.push(k); } catch (e) {}
        log('panel members (for discovering APIs): ' + names.sort().join(','));
    }

    function checkMap() {
        const map = resolveMap();
        if (!map) return;

        // Which ancestor carries the team / lane classes?
        const found = [];
        let p = map;
        for (let i = 0; valid(p) && i < 40; i += 1) {
            const c = classesOf(p, ANCESTOR_CLASSES);
            if (c.length) found.push((probe(() => p.id) || probe(() => p.paneltype)) + ':' + c.join('+'));
            p = probe(() => p.GetParent());
        }
        const ancestorSig = found.join(' ');
        S.friendTeam = ancestorSig.indexOf('Team1IsFriend') !== -1 ? 'Team1'
            : ancestorSig.indexOf('Team2IsFriend') !== -1 ? 'Team2' : null;
        if (ancestorSig !== S.ancestorSig) {
            S.ancestorSig = ancestorSig;
            log('map ancestors with team/lane classes: ' + (ancestorSig || '<none>'));
            log('map itself: ' + describe(map, ANCESTOR_CLASSES));
        }

        const snapshot = S.tick % SNAPSHOT_EVERY === 0;
        const lines = [];
        for (const id of ICON_IDS) {
            const icon = probe(() => map.FindChildTraverse(id));
            const sig = valid(icon) ? classesOf(icon, ICON_CLASSES).join(',') : '<missing>';
            const old = S.iconSigs[id];
            if (old !== undefined && old !== sig) {
                log('OBJECTIVE CHANGE ' + id + ': [' + old + '] -> [' + sig + ']');
                const wasAlive = old.split(',').indexOf('Alive') !== -1;
                const isAlive = sig.split(',').indexOf('Alive') !== -1;
                if (wasAlive && !isAlive) {
                    const side = !S.friendTeam ? 'unknown-side' : id.indexOf(S.friendTeam) === 0 ? 'OURS' : 'ENEMY';
                    const kind = /Tier1/.test(id) ? 'guardian' : /Tier2/.test(id) ? 'walker'
                        : /Titan/.test(id) ? 'patron' : 'core';
                    log('OBJECTIVE KILL map=' + id + ' type=' + kind + ' side=' + side);
                }
            }
            S.iconSigs[id] = sig;
            if (snapshot) lines.push(id + '=[' + sig + ']');
            if (valid(icon)) logMethodsOnce(icon);
        }
        if (snapshot) log('objective snapshot: ' + lines.join(' '));
    }

    // ------------------------------------------------------------ 2+3. feeds

    function resolveFeed() {
        if (valid(S.feed)) return S.feed;
        let dataFeed = probe(() => $.ModHudLookup.find('DataFeed'));
        if (!valid(dataFeed) && !S.searchedFeed) {
            S.searchedFeed = true;
            dataFeed = deepFind('DataFeed');
            log('DataFeed ' + (valid(dataFeed) ? 'found by deep search' : 'NOT FOUND'));
        }
        S.feed = valid(dataFeed) ? (probe(() => dataFeed.FindChildTraverse('EventFeed')) || dataFeed) : null;
        if (valid(S.feed)) log('event feed resolved: ' + describe(S.feed, FEED_CLASSES));
        return valid(S.feed) ? S.feed : null;
    }

    function resolveToasts() {
        if (valid(S.toasts)) return S.toasts;
        let ann = probe(() => $.ModHudLookup.find('CitadelHudGameAnnouncements'));
        if (!valid(ann) && !S.searchedToasts) {
            S.searchedToasts = true;
            ann = deepFind('CitadelHudGameAnnouncements');
            log('announcements ' + (valid(ann) ? 'found by deep search' : 'NOT FOUND'));
        }
        S.toasts = valid(ann) ? (probe(() => ann.FindChildTraverse('ToastManager')) || ann) : null;
        if (valid(S.toasts)) log('announcement toasts resolved: ' + describe(S.toasts, FEED_CLASSES));
        return valid(S.toasts) ? S.toasts : null;
    }

    // Logs each child once, then again whenever its classes or text change (text is often
    // filled in a frame after the panel appears).
    function watchChildren(container, label, classList, depth) {
        if (!container) return;
        for (const child of kids(container)) {
            if (!valid(child)) continue;
            const sig = describe(child, classList) + ' text: ' + texts(child, depth);
            if (child[SEEN] !== sig) {
                log(label + (child[SEEN] ? ' changed: ' : ' new: ') + sig);
                child[SEEN] = sig;
            }
            if (!child.__smackProbeEvent && EVENT_TYPES.indexOf(probe(() => child.paneltype)) !== -1) {
                child.__smackProbeEvent = onEventPanel(child);
            }
        }
    }

    // ------------------------------------------------------------ 4. damage impact

    function checkImpact() {
        if (!valid(S.impact)) S.impact = probe(() => $.ModHudLookup.find('damageImpactInfo'));
        if (!valid(S.impact)) return;
        for (const child of kids(S.impact)) {
            if (!valid(child)) continue;
            const badge = probe(() => child.FindChildTraverse('heroBadge'));
            const image = valid(badge) ? probe(() => badge.FindChildTraverse('HeroImage')) : null;
            const heroNum = valid(image) ? probe(() => image.heroid) : undefined;
            const sig = '[' + classesOf(child, IMPACT_CLASSES).join(',') + '] heroid=' + heroNum +
                ' badgeVisible=' + (valid(badge) ? probe(() => badge.visible) : '<none>') +
                ' text: ' + texts(child, 4);
            if (child[SEEN] === sig) continue;
            child[SEEN] = sig;
            log('damage impact: ' + sig);
        }
    }

    // ------------------------------------------------------------ loop

    function tick() {
        if (!valid(CTX) || store[STORE_KEY] !== GENERATION) return;
        if (probeOn()) {
            const steps = [checkMap,
                () => watchChildren(resolveFeed(), 'team event', FEED_CLASSES, 5),
                () => watchChildren(resolveToasts(), 'announcement', FEED_CLASSES, 5),
                checkImpact, dumpLocalPlayer];
            for (const step of steps) {
                try { step(); } catch (e) { log('step threw: ' + e); }
            }
            S.tick += 1;
        }
        $.Schedule(POLL, tick);
    }

    log('loaded (sends nothing; active while setting probe is on)');
    tick();
})();
