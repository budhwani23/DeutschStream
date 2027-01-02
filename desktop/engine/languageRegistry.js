(function (global) {
  "use strict";

  const LANGUAGES = {
    en: { code: "en", name: "English", nativeName: "English", dir: "ltr", ttsLocale: "en-US", shortTag: "EN" },
    de: { code: "de", name: "German", nativeName: "Deutsch", dir: "ltr", ttsLocale: "de-DE", shortTag: "DE" },
    es: { code: "es", name: "Spanish", nativeName: "Español", dir: "ltr", ttsLocale: "es-ES", shortTag: "ES" },
    it: { code: "it", name: "Italian", nativeName: "Italiano", dir: "ltr", ttsLocale: "it-IT", shortTag: "IT" },
    ur: { code: "ur", name: "Urdu", nativeName: "اردو", dir: "rtl", ttsLocale: "ur-PK", shortTag: "UR" },
    hi: { code: "hi", name: "Hindi", nativeName: "हिन्दी", dir: "ltr", ttsLocale: "hi-IN", shortTag: "HI" },
    ar: { code: "ar", name: "Arabic", nativeName: "العربية", dir: "rtl", ttsLocale: "ar-SA", shortTag: "AR" },
  };

  // Optional rich bundled overlay packs (all 42 pairs are also compiled dynamically from Concept Hub!)
  const BUNDLED_PAIR_PACKS = {
    "en->de": { packFile: "en-de-senses.json", usesBaseGermanDict: true },
    "en->es": { packFile: "en-es.json" },
    "en->it": { packFile: "en-it.json" },
    "ur->de": { packFile: "ur-de.json" },
    "hi->de": { packFile: "hi-de.json" },
    "ar->de": { packFile: "ar-de.json" },
  };

  function getAllSupportedPairs() {
    const codes = Object.keys(LANGUAGES);
    const pairs = [];
    for (const src of codes) {
      for (const tgt of codes) {
        if (src !== tgt) pairs.push(`${src}->${tgt}`);
      }
    }
    return pairs;
  }

  function getPairId(sourceLang, targetLang) {
    const src = String(sourceLang || "en").toLowerCase();
    const tgt = String(targetLang || "de").toLowerCase();
    if (LANGUAGES[src] && LANGUAGES[tgt] && src !== tgt) {
      return `${src}->${tgt}`;
    }
    return src === "de" ? "de->en" : "en->de";
  }

  function getPairMeta(pairId) {
    const parts = String(pairId || "en->de").toLowerCase().split("->");
    const validId = getPairId(parts[0], parts[1]);
    const [src, tgt] = validId.split("->");
    const srcMeta = LANGUAGES[src] || LANGUAGES.en;
    const tgtMeta = LANGUAGES[tgt] || LANGUAGES.de;
    const bundled = BUNDLED_PAIR_PACKS[validId] || {};
    return {
      id: validId,
      source: src,
      target: tgt,
      label: `${srcMeta.name} → ${tgtMeta.name}`,
      shortLabel: `${srcMeta.shortTag} → ${tgtMeta.shortTag}`,
      packFile: bundled.packFile || "",
      usesBaseGermanDict: Boolean(bundled.usesBaseGermanDict),
      sourceMeta: srcMeta,
      targetMeta: tgtMeta,
      srcDir: srcMeta.dir,
      tgtDir: tgtMeta.dir,
      ttsLocale: tgtMeta.ttsLocale,
      shortTag: tgtMeta.shortTag || tgtMeta.code.toUpperCase(),
    };
  }

  const LANGUAGE_PAIRS = Object.fromEntries(getAllSupportedPairs().map((id) => [id, getPairMeta(id)]));

  /**
   * Normalizes source tokens across Latin, Devanagari, Urdu (Nastaliq), and Arabic scripts:
   * - Strips Arabic/Urdu harakat/diacritics ([\u064B-\u065F\u0670\u0640])
   * - Normalizes Alef variants (أ/إ/آ -> ا), Teh Marbuta (ة -> ه), Yeh/Kaf forms
   */
  function normalizeSourceToken(token, sourceLang) {
    if (!token) return "";
    let s = String(token).trim();
    if (!s) return "";
    const lang = String(sourceLang || "en").toLowerCase();

    if (lang === "ar" || lang === "ur") {
      // Strip Arabic/Urdu diacritics (fatha, kasra, damma, shadda, sukun, tatweel)
      s = s.replace(/[\u064B-\u065F\u0670\u0640]/g, "");
      if (lang === "ar") {
        s = s
          .replace(/[أإآٱ]/g, "ا")
          .replace(/ى/g, "ي")
          .replace(/ة/g, "ه");
      } else {
        // Urdu normalization: unify Arabic/Persian Yeh & Kaf + Alef Madda
        s = s
          .replace(/ي/g, "ی")
          .replace(/ك/g, "ک")
          .replace(/ة/g, "ہ")
          .replace(/ه$/g, "ہ");
      }
      return s;
    }

    if (lang === "hi") {
      // Strip Hindi nukta variations cleanly when needed, preserve NFC Devanagari
      return s.normalize("NFC");
    }

    return s.toLowerCase();
  }

  const ScriptBridge =
    (typeof module !== "undefined" && module.exports
      ? require("./scriptBridge")
      : global.DeutschStream && global.DeutschStream.ScriptBridge) || null;

  /**
   * Generates fallback candidate lookup stems for morphologically rich languages:
   * - Arabic: strips compound proclitics (وبالـ / والـ / بالـ / الـ / و / ب / ل / ف / س)
   *   AND possessive/plural enclitics (هم / هن / كم / نا / ها / ون / ين / ات / ان / ه / ي / ك)
   * - Urdu & Hindi: oblique plural endings + cross-script Urdu<->Hindi<->Roman bridge!
   * - English: regular plural / -ed / -ing stems.
   */
  function getSourceLookupCandidates(rawToken, sourceLang) {
    const norm = normalizeSourceToken(rawToken, sourceLang);
    if (!norm) return [];
    const out = [norm];
    const lang = String(sourceLang || "en").toLowerCase();

    if (lang === "ar") {
      const prefixes = ["وبال", "وكال", "وفال", "وال", "بال", "كال", "فال", "ال", "لل", "و", "ب", "ف", "ل", "س"];
      const suffixes = ["هم", "هن", "كم", "نا", "ها", "ون", "ين", "ات", "ان", "ه", "ي", "ك"];
      const baseStems = [norm];

      for (const p of prefixes) {
        if (norm.startsWith(p) && norm.length - p.length >= 2) {
          const stem = norm.slice(p.length);
          out.push(stem);
          baseStems.push(stem);
        }
      }
      for (const st of baseStems) {
        for (const suf of suffixes) {
          if (st.endsWith(suf) && st.length - suf.length >= 2) {
            out.push(st.slice(0, -suf.length));
          }
        }
      }
    } else if (lang === "ur") {
      if (norm.endsWith("وں") && norm.length > 3) out.push(norm.slice(0, -2));
      if (norm.endsWith("یں") && norm.length > 3) out.push(norm.slice(0, -2));
      if (ScriptBridge && typeof ScriptBridge.getCrossScriptEquivalents === "function") {
        for (const eq of ScriptBridge.getCrossScriptEquivalents(norm, "ur")) {
          out.push(normalizeSourceToken(eq, "ur"));
        }
      }
    } else if (lang === "hi") {
      if (norm.endsWith("ों") && norm.length > 2) out.push(norm.slice(0, -2));
      if (norm.endsWith("ें") && norm.length > 2) out.push(norm.slice(0, -2));
      if (ScriptBridge && typeof ScriptBridge.getCrossScriptEquivalents === "function") {
        for (const eq of ScriptBridge.getCrossScriptEquivalents(norm, "hi")) {
          out.push(normalizeSourceToken(eq, "hi"));
        }
      }
    } else if (lang === "es") {
      if (norm.endsWith("es") && norm.length > 4) out.push(norm.slice(0, -2));
      if (norm.endsWith("s") && norm.length > 3) out.push(norm.slice(0, -1));
    } else if (lang === "it") {
      if ((norm.endsWith("i") || norm.endsWith("e")) && norm.length > 3) {
        out.push(norm.slice(0, -1) + "o");
        out.push(norm.slice(0, -1) + "a");
      }
    } else if (lang === "de") {
      if (norm.endsWith("en") && norm.length > 4) out.push(norm.slice(0, -2));
      if (norm.endsWith("e") && norm.length > 3) out.push(norm.slice(0, -1));
    } else if (lang === "en") {
      if (norm.endsWith("ies") && norm.length > 4) out.push(norm.slice(0, -3) + "y");
      if (norm.endsWith("es") && norm.length > 4) out.push(norm.slice(0, -2));
      if (norm.endsWith("s") && norm.length > 3 && !norm.endsWith("ss")) out.push(norm.slice(0, -1));
      if (norm.endsWith("ed") && norm.length > 4) {
        out.push(norm.slice(0, -2));
        out.push(norm.slice(0, -1));
      }
      if (norm.endsWith("ing") && norm.length > 5) {
        out.push(norm.slice(0, -3));
        out.push(norm.slice(0, -3) + "e");
      }
    }

    return Array.from(new Set(out));
  }

  /**
   * Lightweight English-friendly phonetic hints for Spanish and Italian target words
   * (delegates German to existing DS.Pronunciation.toEnglishPronunciation).
   */
  function toTargetPronunciation(text, targetLang, germanPronouncer) {
    if (!text) return "";
    const lang = String(targetLang || "de").toLowerCase();
    if (lang === "de" && germanPronouncer && typeof germanPronouncer.toEnglishPronunciation === "function") {
      return germanPronouncer.toEnglishPronunciation(text);
    }

    const words = String(text).trim().split(/\s+/);
    if (lang === "es") {
      return words
        .map((w) =>
          w
            .toLowerCase()
            .replace(/ll/g, "y")
            .replace(/ñ/g, "ny")
            .replace(/qu([eiéí])/g, "k$1")
            .replace(/ch/g, "ch")
            .replace(/c([eiéí])/g, "s$1")
            .replace(/g([eiéí])/g, "h$1")
            .replace(/j/g, "h")
            .replace(/^h/g, "")
            .replace(/z/g, "s")
            .replace(/á/g, "AH")
            .replace(/é/g, "EH")
            .replace(/í/g, "EE")
            .replace(/ó/g, "OH")
            .replace(/ú/g, "OO")
            .replace(/a/g, "ah")
            .replace(/e/g, "eh")
            .replace(/i/g, "ee")
            .replace(/o/g, "oh")
            .replace(/u/g, "oo")
        )
        .join(" ");
    }

    if (lang === "it") {
      return words
        .map((w) =>
          w
            .toLowerCase()
            .replace(/gli/g, "lyee")
            .replace(/gn/g, "ny")
            .replace(/sc([eiéí])/g, "sh$1")
            .replace(/ch([eiéí])/g, "k$1")
            .replace(/gh([eiéí])/g, "g$1")
            .replace(/c([eiéí])/g, "ch$1")
            .replace(/g([eiéí])/g, "j$1")
            .replace(/zz/g, "ts")
            .replace(/z/g, "ts")
            .replace(/à/g, "AH")
            .replace(/[èé]/g, "EH")
            .replace(/ì/g, "EE")
            .replace(/[òó]/g, "OH")
            .replace(/ù/g, "OO")
            .replace(/a/g, "ah")
            .replace(/e/g, "eh")
            .replace(/i/g, "ee")
            .replace(/o/g, "oh")
            .replace(/u/g, "oo")
        )
        .join(" ");
    }

    return "";
  }

  const exported = {
    LANGUAGES,
    LANGUAGE_PAIRS,
    getAllSupportedPairs,
    getPairId,
    getPairMeta,
    normalizeSourceToken,
    getSourceLookupCandidates,
    toTargetPronunciation,
  };

  if (typeof global !== "undefined") {
    global.DeutschStream = global.DeutschStream || {};
    global.DeutschStream.LanguageRegistry = exported;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
