export const ID = "wfrp4e-temple-of-spite";
const LANGUAGE = "language";

export function registerSettings() {
    const polish = game.i18n.lang?.startsWith("pl");
    game.settings.register(ID, LANGUAGE, {
        name: polish ? "Język modułu" : "Module Language",
        hint: polish
            ? "Język reguł modułu, wyników tabel, komunikatów i okien dla całego świata."
            : "Language for this module's rules, table results, messages and dialogs in this world.",
        scope: "world",
        config: true,
        type: String,
        choices: { pl: "Polski", en: "English" },
        default: "pl",
        requiresReload: true
    });
}

export const isPolish = () => game.settings.get(ID, LANGUAGE) === "pl";
export const t = (en, pl) => isPolish() ? pl : en;

export function extendPreparation(documentName, prepare) {
    const prototype = CONFIG[documentName].documentClass.prototype;
    const original = prototype.prepareDerivedData;
    prototype.prepareDerivedData = function() {
        original.call(this);
        prepare(this);
    };
}
