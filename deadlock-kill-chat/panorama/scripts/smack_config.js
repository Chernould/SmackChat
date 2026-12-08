// SmackChat default settings.
//
// These are the defaults everyone starts with. Changes made in the in-game panel (Esc menu >
// SmackChat) are saved on the player's PC and override these; a setting the player never changed
// follows this file, so changing a default here and rebuilding reaches them too.
//
// Per-hero line weights are not here: their defaults live in each hero file's `vsChance`.

$.SmackChatConfig = {
    // Master switch. false = never send anything.
    enabled: true,

    // Log what the mod is doing to the console as "[SmackChat] ...". Leave off for normal play:
    // each kill writes several console lines, which can cost a frame.
    debug: false,

    // Objective probe (smack_probe.js): watches the HUD for objective events and logs them as
    // "[SmackChat probe] ...". For testing only -- it does extra HUD work and can stutter.
    probe: false,
};
