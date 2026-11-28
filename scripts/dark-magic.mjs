import { installSoulPacts } from "./soul-pacts.mjs";
import { COMPLICATIONS_UUID, complicationsTitle } from "./complications.mjs";
import { ID, t } from "./settings.mjs";

const LORE = "templeDark";
const SEVERITIES = ["minormis", "majormis", "catastrophicmis"];
const LABELS = { minormis: "ROLL.MinorMis", majormis: "ROLL.MajorMis", catastrophicmis: "ROLL.CatastrophicMis" };
const CORRUPTION_EN = "Dark Magic · +1 Corruption Point";
const CORRUPTION_PL = "Mroczna Magia · +1 punkt Corruption";

function usesLore(item) {
    const lore = item?.system?.lore;
    return lore?.chosen ? lore.chosen === LORE : [lore?.value].flat().includes(LORE);
}

function addComplication(result) {
    result.other = (result.other ?? []).filter(text => !String(text).includes("data-temple-complications"));
    result.other.push('<button type="button" data-temple-complications><i class="fa-solid fa-dice"></i> ' +
        complicationsTitle() + '</button>');
}

function cancelMiscast(result) {
    delete result.tables.miscast;
    for (const key of SEVERITIES) delete result[key];
    result.tooltips.miscast = "";
    result.other = result.other.filter(text => text !== CORRUPTION_EN && text !== CORRUPTION_PL);
}

export function installDarkMagic() {
    const corruption = new Map();

    async function adjustCorruption(actor, amount) {
        if (!actor?.isOwner || !actor.system.status?.corruption) return;
        const old = corruption.get(actor.uuid) ?? Promise.resolve();
        const saved = old.catch(() => {}).then(() =>
            actor.update({ "system.status.corruption.value": Math.max(0, amount + Number(actor.system.status.corruption.value ?? 0)) }));
        corruption.set(actor.uuid, saved);
        try {
            await saved;
        } finally {
            if (corruption.get(actor.uuid) === saved) corruption.delete(actor.uuid);
        }
    }

    function applyDarkMagic(test, casting) {
        if (!usesLore(test.item) || !test.actor) return;
        const { result, preData } = test;
        const tables = result.tables ??= {};
        const forced = Number(result.roll) % 10 === 8;
        let severity = tables.miscast?.key;
        for (const key of SEVERITIES) {
            if (tables["null" + key] && SEVERITIES.indexOf(key) > SEVERITIES.indexOf(severity)) severity = key;
            delete tables["null" + key];
            delete result["null" + key];
        }
        const actualCast = casting && !preData?.dispel;
        const diction = test.actor.items.some(item => item.type === "talent" && item.name === "Instinctive Diction");
        if (forced || (severity && !diction)) severity = "majormis";

        if (severity) {
            for (const key of SEVERITIES) delete result[key];
            if (casting && test.item.name === "Arnzipal’s Dimensional Door") {
                delete tables.miscast;
                (result.other ??= []).push(t(
                    "Arnzipal’s Dimensional Door — the nearer doorway opens into the Realm of Chaos. Resolve Manifest Lesser Daemon.",
                    "Arnzipal’s Dimensional Door — bliższe przejście otwiera się do Realm of Chaos. Rozlicz Manifest Lesser Daemon."));
            } else {
                const label = game.i18n.localize(LABELS[severity]);
                tables.miscast = { label, class: "fumble-roll", key: severity };
                result[severity] = label;
            }
        }
        const syphoned = casting && test.message?.getFlag(ID, "syphonHarm") === true;
        if (forced && !syphoned && (!casting || actualCast)) {
            (result.other ??= []).push(t(CORRUPTION_EN, CORRUPTION_PL));
            // Add SL and editing an existing test reuse the same roll.
            // WFRP4e clears messageId when the dice are rolled again.
            if (!test.context?.messageId) {
                if (actualCast) result.templeCorruption = 1;
                void adjustCorruption(test.actor, 1).catch(error => console.error(ID, error));
            } else if (test.message?.system.testData?.result.templeCorruption) {
                result.templeCorruption = test.message.system.testData.result.templeCorruption;
            }
        }
        const overcast = result.slOver ?? Number(result.SL) - Number(test.item.system.cn.value);
        if (actualCast && result.castOutcome === "success" && overcast > 4) {
            addComplication(result);
        }
        // The system reruns the original cast after an opposed dispel, with
        // the dispeller's SL subtracted, rather than creating a new CastTest.
        if (casting && preData?.dispel && Number(result.dispel?.SL) < 0 && result.castOutcome !== "success") {
            addComplication(result);
        }
        if (syphoned) cancelMiscast(result);
    }

    Hooks.on("wfrp4e:rollCastTest", test => applyDarkMagic(test, true));
    Hooks.on("wfrp4e:rollChannelTest", test => applyDarkMagic(test, false));
    installSoulPacts({ usesLore, adjustCorruption, cancelMiscast });
    Hooks.on("renderChatMessageHTML", (message, html) => {
        for (const button of html.querySelectorAll("[data-temple-complications]")) {
            button.lastChild.textContent = " " + complicationsTitle();
            button.addEventListener("click", async event => {
                event.preventDefault();
                if (button.disabled) return;
                button.disabled = true;
                try {
                    const table = await fromUuid(COMPLICATIONS_UUID);
                    if (!table) throw new Error(t("The complications table is unavailable.", "Tabela komplikacji jest niedostępna."));
                    const rollMode = message.blind ? "blindroll" : !message.whisper.length ? "publicroll"
                        : message.whisper.length === 1 && message.whisper[0] === game.user.id ? "selfroll" : "gmroll";
                    await table.draw({ rollMode });
                } catch (error) {
                    ui.notifications.error(error.message);
                } finally {
                    button.disabled = false;
                }
            });
        }
    });
}
