(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  // Hand-tuned phonetic guides for loanwords, irregulars, and high-frequency words
  const PHONETIC_OVERRIDES = {
    der: "dehr",
    die: "dee",
    das: "dahs",
    ein: "eyn",
    eine: "EYE-nuh",
    und: "oont",
    oder: "OH-der",
    aber: "AH-ber",
    nicht: "nikht",
    ich: "ikh",
    du: "doo",
    er: "ehr",
    sie: "zee",
    es: "ess",
    wir: "veer",
    ihr: "eer",
    ist: "ist",
    sind: "zint",
    war: "vahr",
    waren: "VAH-ren",
    haben: "HAH-ben",
    sein: "zeyn",
    werden: "VEHR-den",
    können: "KUR-nen",
    kann: "kahn",
    müssen: "MEW-sen",
    muss: "moos",
    sollen: "ZOH-len",
    sollten: "ZOHL-ten",
    wollen: "VOH-len",
    mögen: "MUR-gen",
    wie: "vee",
    was: "vahs",
    wer: "vehr",
    wo: "voh",
    wann: "vahn",
    warum: "vah-ROOM",
    weil: "vyle",
    wenn: "ven",
    zeit: "tsyte",
    jahr: "yahr",
    jahre: "YAH-ruh",
    buch: "bookh",
    bücher: "BEW-kher",
    haus: "hows",
    häuser: "HOY-zer",
    entscheidung: "ent-SHY-doong",
    entscheidungen: "ent-SHY-doong-en",
    beruf: "beh-ROOF",
    berufe: "beh-ROO-fuh",
    anzeige: "AHN-tsy-guh",
    anzeigen: "AHN-tsy-gen",
    arbeit: "AHR-byt",
    arbeiten: "AHR-by-ten",
    entwicklung: "ent-VIK-loong",
    entwickler: "ent-VIK-ler",
    wissenschaft: "VIS-en-shahft",
    geschichte: "geh-SHIKH-tuh",
    sprache: "SHPRAH-khuh",
    straße: "SHTRAH-suh",
    stadt: "shtaht",
    städte: "SHTEH-tuh",
    schule: "SHOO-luh",
    schön: "shurn",
    gut: "goot",
    schlecht: "shlekht",
    groß: "grohs",
    klein: "klyn",
    neu: "noy",
    alt: "ahlt",
    jung: "yoong",
    früh: "frew",
    spät: "shpayt",
    schnell: "shnel",
    langsam: "LAHNG-zahm",
    wichtig: "VIKH-tikh",
    richtig: "RIKH-tikh",
    falsch: "fahlsh",
    einfach: "EYN-fahkh",
    schwierig: "SHVEE-rikh",
    möglich: "MURK-likh",
    natürlich: "nah-TEWR-likh",
    wirklich: "VEERK-likh",
    eigentlich: "EYE-gent-likh",
    vielleicht: "fee-LYKHT",
    wahrscheinlich: "vahr-SHYN-likh",
    plötzlich: "PLURTS-likh",
    überraschung: "ew-ber-RAH-shoong",
    freund: "froynt",
    freunde: "FROYN-duh",
    leute: "LOY-tuh",
    mensch: "mensh",
    menschen: "MEN-shen",
    mädchen: "MAYT-khen",
    junge: "YOONG-uh",
    frau: "frow",
    mann: "mahn",
    kind: "kint",
    kinder: "KIN-der",
    familie: "fah-MEE-lee-uh",
    mutter: "MOO-ter",
    vater: "FAH-ter",
    wasser: "VAH-ser",
    essen: "ES-en",
    trinken: "TRING-ken",
    gehen: "GAY-en",
    kommen: "KOH-men",
    sehen: "ZAY-en",
    sprechen: "SHPREH-khen",
    machen: "MAH-khen",
    wissen: "VIS-en",
    denken: "DENG-ken",
    verstehen: "fehr-SHTAY-en",
    lernen: "LEHR-nen",
    lesen: "LAY-zen",
    schreiben: "SHRY-ben",
    fahren: "FAH-ren",
    laufen: "LOW-fen",
    während: "VEH-rent",
    zusammen: "tsoo-ZAH-men",
    zurück: "tsoo-REWK",
    zukunft: "TSOO-koonft",
    vergangenheit: "fehr-GAHNG-en-hyt",
    gegenwart: "GAY-gen-vahrt",
    computer: "kom-PYOO-ter",
    software: "ZOFT-vehr",
    hardware: "HAHRT-vehr",
    internet: "IN-ter-net",
    video: "VEE-deh-oh",
    restaurant: "res-toh-RAHNT",
    büro: "byoo-ROH",
    café: "kah-FAY",
    chef: "shef",
    chance: "SHAHN-suh",
    niveau: "nee-VOH",
    design: "dee-ZINE",
    manager: "MEH-neh-jer",
    ingenieur: "in-zheh-NYOOR",
    universität: "oo-nee-vehr-zee-TAYT",
    technologie: "tekh-noh-loh-GEE",
    strategie: "shtra-teh-GEE",
    psychologie: "psyoo-khoh-loh-GEE",
    orange: "oh-RAHN-zhuh",
    team: "teem",
    trend: "trent",
    trends: "trents",
    job: "jop",
    usa: "oo-es-AH",
    ki: "kah-EE",
    feedback: "FEET-bek",
    podcast: "POHT-kahst",
    startup: "SHTAHRT-ahp",
    cloud: "klowt",
    browser: "BROW-zer",
    app: "ehp",
    code: "koht",
    demo: "DAY-moh",
    email: "EE-mayl",
    "e-mail": "EE-mayl",
    okay: "oh-KAY",
    ok: "oh-KAY",
  };

  function respellSingleWord(word) {
    if (!word) return "";
    const clean = String(word).trim();
    const lower = clean.toLowerCase();
    if (!lower) return "";

    if (Object.prototype.hasOwnProperty.call(PHONETIC_OVERRIDES, lower)) {
      return PHONETIC_OVERRIDES[lower];
    }

    let out = "";
    let i = 0;
    const len = lower.length;

    // Cleanly separate common German prefixes for readable syllables
    const PREFIXES = [
      ["zusammen", "tsoo-ZAH-men-"],
      ["wieder", "VEE-der-"],
      ["wider", "VEE-der-"],
      ["unter", "OON-ter-"],
      ["über", "EW-ber-"],
      ["ver", "fehr-"],
      ["ent", "ent-"],
      ["zer", "tsehr-"],
      ["aus", "ows-"],
      ["auf", "owf-"],
      ["ein", "eyn-"],
      ["vor", "for-"],
      ["ge", "geh-"],
      ["be", "beh-"],
      ["er", "ehr-"],
    ];

    for (const [pref, phoneticPref] of PREFIXES) {
      if (lower.startsWith(pref) && len >= pref.length + 3) {
        out += phoneticPref;
        i = pref.length;
        break;
      }
    }

    while (i < len) {
      const rest = lower.slice(i);
      const prev = i > 0 ? lower[i - 1] : "";
      const atStart = i === 0 || out.endsWith("-");
      const atEnd = i === len - 1;

      // Longest clusters first
      if (rest.startsWith("tsch")) {
        out += "ch";
        i += 4;
      } else if (rest.startsWith("tion") && i + 4 === len) {
        out += "-tsyohn";
        i += 4;
      } else if (rest.startsWith("sch")) {
        out += "sh";
        i += 3;
      } else if (rest.startsWith("ung") && i + 3 === len) {
        out += (out.length > 2 && !out.endsWith("-") ? "-" : "") + "oong";
        i += 3;
      } else if (rest.startsWith("keit") && i + 4 === len) {
        out += "-kyt";
        i += 4;
      } else if (rest.startsWith("heit") && i + 4 === len) {
        out += "-hyt";
        i += 4;
      } else if (rest.startsWith("lich") && i + 4 === len) {
        out += "-likh";
        i += 4;
      } else if (rest.startsWith("chen") && i + 4 === len) {
        out += "-khen";
        i += 4;
      } else if (rest.startsWith("ig") && i + 2 === len) {
        out += "ikh";
        i += 2;
      } else if (rest.startsWith("ch")) {
        out += "kh";
        i += 2;
      } else if (rest.startsWith("ck")) {
        out += "k";
        i += 2;
      } else if (rest.startsWith("ph")) {
        out += "f";
        i += 2;
      } else if (rest.startsWith("th")) {
        out += "t";
        i += 2;
      } else if (rest.startsWith("qu")) {
        out += "kv";
        i += 2;
      } else if (rest.startsWith("tz")) {
        out += "ts";
        i += 2;
      } else if (atStart && rest.startsWith("sp")) {
        out += "shp";
        i += 2;
      } else if (atStart && rest.startsWith("st")) {
        out += "sht";
        i += 2;
      } else if (rest.startsWith("ei") || rest.startsWith("ai")) {
        out += "eye";
        i += 2;
      } else if (rest.startsWith("ie")) {
        out += "ee";
        i += 2;
      } else if (rest.startsWith("eu") || rest.startsWith("äu")) {
        out += "oy";
        i += 2;
      } else if (rest.startsWith("au")) {
        out += "ow";
        i += 2;
      } else if (rest.startsWith("ah")) {
        out += "ah";
        i += 2;
      } else if (rest.startsWith("eh")) {
        out += "ay";
        i += 2;
      } else if (rest.startsWith("ih")) {
        out += "ee";
        i += 2;
      } else if (rest.startsWith("oh")) {
        out += "oh";
        i += 2;
      } else if (rest.startsWith("uh")) {
        out += "oo";
        i += 2;
      } else if (rest.startsWith("äh")) {
        out += "ay";
        i += 2;
      } else if (rest.startsWith("öh")) {
        out += "ur";
        i += 2;
      } else if (rest.startsWith("üh")) {
        out += "ew";
        i += 2;
      } else if (rest.startsWith("ng")) {
        out += "ng";
        i += 2;
      } else if (rest.startsWith("ß")) {
        out += "ss";
        i += 1;
      } else if (lower[i] === "ä") {
        out += "eh";
        i += 1;
      } else if (lower[i] === "ö") {
        out += "ur";
        i += 1;
      } else if (lower[i] === "ü") {
        out += "ew";
        i += 1;
      } else if (lower[i] === "z") {
        out += "ts";
        i += 1;
      } else if (lower[i] === "w") {
        out += "v";
        i += 1;
      } else if (lower[i] === "v") {
        out += "f";
        i += 1;
      } else if (lower[i] === "j") {
        out += "y";
        i += 1;
      } else if (lower[i] === "s") {
        const nextCh = lower[i + 1] || "";
        if (nextCh === "s") {
          out += "ss";
          i += 2;
        } else if (/[aeiouäöü]/.test(nextCh) && (atStart || /[aeiouäöülnr]/.test(prev))) {
          out += "z";
          i += 1;
        } else {
          out += "s";
          i += 1;
        }
      } else if (lower[i] === "a") {
        out += "ah";
        i += 1;
      } else if (lower[i] === "u") {
        out += "oo";
        i += 1;
      } else if (lower[i] === "o") {
        out += "oh";
        i += 1;
      } else if (lower[i] === "e") {
        if (atEnd && len > 2) {
          out += "uh";
        } else {
          const nextCh = lower[i + 1] || "";
          const next2 = lower[i + 2] || "";
          // Short "e" before double consonants or ending -en/-er/-el/-es
          if (
            (nextCh === "n" || nextCh === "r" || nextCh === "l" || nextCh === "s") &&
            (!next2 || !/[aeiouäöü]/.test(next2))
          ) {
            out += "e";
          } else {
            out += "eh";
          }
        }
        i += 1;
      } else if (lower[i] === "i") {
        out += atEnd ? "ee" : "i";
        i += 1;
      } else if (lower[i] === "d" && atEnd) {
        out += "t";
        i += 1;
      } else if (lower[i] === "b" && atEnd) {
        out += "p";
        i += 1;
      } else if (lower[i] === "h" && !atStart && /[aeiouäöü]/.test(prev)) {
        i += 1;
      } else {
        out += lower[i];
        i += 1;
      }
    }

    return out
      .replace(/^[-]+|[-]+$/g, "")
      .replace(/--+/g, "-")
      .replace(/eher$/g, "er")
      .replace(/ehen$/g, "en");
  }

  function toEnglishPronunciation(germanText) {
    if (!germanText || typeof germanText !== "string") return "";
    return germanText
      .trim()
      .split(/\s+/)
      .map((part) => {
        if (part.includes("-")) {
          return part.split("-").map(respellSingleWord).join("-");
        }
        return respellSingleWord(part);
      })
      .filter(Boolean)
      .join(" ");
  }

  function pickGermanVoice() {
    if (typeof global.speechSynthesis === "undefined") return null;
    const voices = global.speechSynthesis.getVoices() || [];
    if (voices.length === 0) return null;
    return (
      voices.find((v) => v.lang && v.lang.toLowerCase() === "de-de" && /google|natural|anna|helena/i.test(v.name)) ||
      voices.find((v) => v.lang && v.lang.toLowerCase() === "de-de") ||
      voices.find((v) => v.lang && v.lang.toLowerCase().startsWith("de")) ||
      null
    );
  }

  function speakGerman(text, options) {
    if (!text || typeof global.speechSynthesis === "undefined") return false;
    const opts = options || {};
    try {
      global.speechSynthesis.cancel();
      const utterance = new global.SpeechSynthesisUtterance(String(text).trim());
      utterance.lang = "de-DE";
      utterance.rate = typeof opts.rate === "number" ? opts.rate : 0.9;
      utterance.pitch = 1.0;

      const voice = pickGermanVoice();
      if (voice) utterance.voice = voice;

      if (typeof opts.onStart === "function") utterance.onstart = opts.onStart;
      if (typeof opts.onEnd === "function") {
        utterance.onend = opts.onEnd;
        utterance.onerror = opts.onEnd;
      }

      global.speechSynthesis.speak(utterance);
      return true;
    } catch (_) {
      return false;
    }
  }

  DS.Pronunciation = {
    toEnglishPronunciation,
    speakGerman,
    respellSingleWord,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { toEnglishPronunciation, speakGerman, respellSingleWord };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
