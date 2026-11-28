import { extendPreparation, ID, isPolish, t } from "./settings.mjs";

const TABLE_ID = "f74b9bdbb35b8ef7";
export const COMPLICATIONS_UUID = "Compendium." + ID + ".tables.RollTable." + TABLE_ID;
export const complicationsTitle = () => t("Dark Magic Complications", "Komplikacje Mrocznej Magii");

const polishNames = new Map([
    ["Ashen Scars", "Popielate blizny"],
    ["Wrongness", "Niepokój"],
    ["Skewed Gravity", "Zaburzona grawitacja"],
    ["Unravelling Matter", "Rozpad materii"],
    ["Black Ichor", "Czarny ichor"],
    ["Dominant Wind", "Dominujący Wiatr"],
    ["Whispering Imps", "Szepczące chochliki"],
    ["Warpstone Shard", "Odłamek spaczenia"]
]);

function isComplications(table) {
    return table?.uuid === COMPLICATIONS_UUID || table?._stats?.compendiumSource === COMPLICATIONS_UUID ||
        table?.getFlag("core", "sourceId") === COMPLICATIONS_UUID;
}

export function installComplications() {
    extendPreparation("RollTable", table => {
        if (!isComplications(table)) return;
        table.name = complicationsTitle();
        if (table._source.description === "<p>Temple of Spite · p. 63</p>") {
            table.description = t("<p>Temple of Spite · p. 63</p>", "<p>Temple of Spite · s. 63</p>");
        }
    });
    extendPreparation("TableResult", result => {
        if (!isComplications(result.parent)) return;
        const description = result._source.description ?? "";
        const legacy = description.match(/^(<p>[^<]*<\/p>)(<p>[^<]*<\/p>)$/);
        const pol = result.getFlag(ID, "descriptionPl");
        if (pol || legacy) result.description = isPolish() ? pol ?? legacy[2] : legacy?.[1] ?? description;
        if (isPolish()) result.name = polishNames.get(result._source.name) ?? result.name;
    });
}
