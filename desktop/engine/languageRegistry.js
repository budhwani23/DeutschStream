(function (global) {
  "use strict";

  const LANGUAGES = {
    en: { code: "en", name: "English", nativeName: "English", dir: "ltr", ttsLocale: "en-US" },
    de: { code: "de", name: "German", nativeName: "Deutsch", dir: "ltr", ttsLocale: "de-DE", shortTag: "DE" },
    es: { code: "es", name: "Spanish", nativeName: "Español", dir: "ltr", ttsLocale: "es-ES", shortTag: "ES" },
    it: { code: "it", name: "Italian", nativeName: "Italiano", dir: "ltr", ttsLocale: "it-IT", shortTag: "IT" },
    ur: { code: "ur", name: "Urdu", nativeName: "اردو", dir: "rtl", ttsLocale: "ur-PK", shortTag: "UR" },
    hi: { code: "hi", name: "Hindi", nativeName: "हिन्दी", dir: "ltr", ttsLocale: "hi-IN", shortTag: "HI" },
    ar: { code: "ar", name: "Arabic", nativeName: "العربية", dir: "rtl", ttsLocale: "ar-SA", shortTag: "AR" },
  };

  const LANGUAGE_PAIRS = {
    "en->de": {
      id: "en->de",
      source: "en",
      target: "de",
      label: "English → German",
      shortLabel: "EN → DE",
      packFile: "en-de-senses.json", // Layered on top of extension/data/de_freq_1000.json
      usesBaseGermanDict: true,
    },
    "en->es": {
      id: "en->es",
      source: "en",
      target: "es",
      label: "English → Spanish",
      shortLabel: "EN → ES",
      packFile: "en-es.json",
    },
    "en->it": {
      id: "en->it",
      source: "en",
      target: "it",
      label: "English → Italian",
      shortLabel: "EN → IT",
      packFile: "en-it.json",
    },
    "ur->de": {
      id: "ur->de",
      source: "ur",
      target: "de",
      label: "Urdu → German",
      shortLabel: "UR → DE",
      packFile: "ur-de.json",
    },
    "hi->de": {
      id: "hi->de",
      source: "hi",
      target: "de",
      label: "Hindi → German",
      shortLabel: "HI → DE",
      packFile: "hi-de.json",
    },
    "ar->de": {
      id: "ar->de",
      source: "ar",
      target: "de",
      label: "Arabic → German",
      shortLabel: "AR → DE",
      packFile: "ar-de.json",
    },
  };

  function getPairId(sourceLang, targetLang) {
    const src = String(sourceLang || "en").toLowerCase();
    const tgt = String(targetLang || "de").toLowerCase();
    const key = `${src}->${tgt}`;
    return LANGUAGE_PAIRS[key] ? key : "en->de";
  }

  function getPairMeta(pairId) {
    const pair = LANGUAGE_PAIRS[pairId] || LANGUAGE_PAIRS["en->de"];
    const srcMeta = LANGUAGES[pair.source] || LANGUAGES.en;
    const tgtMeta = LANGUAGES[pair.target] || LANGUAGES.de;
    return {
      ...pair,
      sourceMeta: srcMeta,
      targetMeta: tgtMeta,
      srcDir: srcMeta.dir,
      tgtDir: tgtMeta.dir,
      ttsLocale: tgtMeta.ttsLocale,
      shortTag: tgtMeta.shortTag || tgtMeta.code.toUpperCase(),
    };
  }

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
