(function (global) {
  "use strict";

  // Curated 3-way Hindustani lexical bridge: [Urdu Nastaliq, Hindi Devanagari, Roman Urdu/Hinglish]
  const LEXICON_TRIPLES = [
    // Function words & grammar glue (high frequency in every sentence)
    ["میں", "मैं", "main"],
    ["ہم", "हम", "hum"],
    ["تم", "तुम", "tum"],
    ["آپ", "आप", "aap"],
    ["وہ", "वह", "woh"],
    ["یہ", "यह", "yeh"],
    ["ہے", "है", "hai"],
    ["ہیں", "हैं", "hain"],
    ["ہوں", "हूँ", "hoon"],
    ["تھا", "था", "tha"],
    ["تھی", "थी", "thi"],
    ["تھے", "थे", "the"],
    ["ہوگا", "होगा", "hoga"],
    ["ہوگی", "होगी", "hogi"],
    ["ہوںگے", "होंगे", "honge"],
    ["کا", "का", "ka"],
    ["کی", "की", "ki"],
    ["کے", "के", "ke"],
    ["کو", "को", "ko"],
    ["سے", "से", "se"],
    ["پر", "पर", "par"],
    ["اور", "और", "aur"],
    ["لیکن", "लेकिन", "lekin"],
    ["مگر", "मगर", "magar"],
    ["یا", "या", "ya"],
    ["نہیں", "नहीं", "nahin"],
    ["نہ", "न", "na"],
    ["ہاں", "हाँ", "haan"],
    ["بہت", "बहुत", "bahut"],
    ["سب", "सब", "sab"],
    ["کچھ", "कुछ", "kuch"],
    ["کوئی", "कोई", "koi"],
    ["کیا", "क्या", "kya"],
    ["کیوں", "क्यों", "kyun"],
    ["کب", "कब", "kab"],
    ["کہاں", "कहाँ", "kahan"],
    ["کیسے", "कैसे", "kaise"],
    ["کون", "कौन", "kaun"],
    ["اب", "अब", "ab"],
    ["ابھی", "अभी", "abhi"],
    ["یہاں", "यहाँ", "yahan"],
    ["وہاں", "वहाँ", "wahan"],
    ["پھر", "फिर", "phir"],
    ["بھی", "भी", "bhi"],
    ["صرف", "सिर्फ", "sirf"],
    ["ایک", "एक", "ek"],
    ["دو", "दो", "do"],
    ["تین", "तीन", "teen"],
    ["ہوئی", "हुई", "hui"],
    ["ہوا", "हुआ", "hua"],
    ["گیا", "गया", "gaya"],
    ["آیا", "आया", "aaya"],
    // Core conversational nouns, adjectives, adverbs & verbs
    ["فیصلہ", "फैसला", "faisla"],
    ["گھر", "घर", "ghar"],
    ["کتاب", "किताब", "kitab"],
    ["کتابیں", "किताबें", "kitabein"],
    ["وقت", "वक़्त", "waqt"],
    ["پانی", "पानी", "pani"],
    ["دوست", "दोस्त", "dost"],
    ["دوستوں", "दोस्तों", "doston"],
    ["شہر", "शहर", "shehar"],
    ["زندگی", "ज़िंदगी", "zindagi"],
    ["دنیا", "दुनिया", "dunya"],
    ["صبح", "सुबह", "subah"],
    ["رات", "रात", "raat"],
    ["دن", "दिन", "din"],
    ["سال", "साल", "saal"],
    ["سورج", "सूरज", "suraj"],
    ["چاند", "चाँद", "chaand"],
    ["بارش", "बारिश", "barish"],
    ["راستہ", "रास्ता", "rasta"],
    ["دروازہ", "दरवाज़ा", "darwaza"],
    ["کھڑکی", "खिड़की", "khirki"],
    ["خاندان", "परिवार", "khandan"],
    ["ماں", "माँ", "maa"],
    ["باپ", "पिता", "baap"],
    ["بھائی", "भाई", "bhai"],
    ["بہن", "बहन", "behen"],
    ["آدمی", "आदमी", "aadmi"],
    ["عورت", "औरत", "aurat"],
    ["بچہ", "बच्चा", "bacha"],
    ["بچے", "बच्चे", "bache"],
    ["زبان", "भाषा", "zuban"],
    ["سچ", "सच", "sach"],
    ["سوال", "सवाल", "sawal"],
    ["جواب", "जवाब", "jawab"],
    ["کام", "काम", "kaam"],
    ["پیسہ", "पैसा", "paisa"],
    ["کھانا", "खाना", "khana"],
    ["دل", "दिल", "dil"],
    ["آواز", "आवाज़", "awaz"],
    ["خواب", "सपना", "khwab"],
    ["امید", "उम्मीद", "umeed"],
    ["محبت", "प्यार", "mohabbat"],
    ["خوف", "डर", "khauf"],
    ["مسئلہ", "समस्या", "masla"],
    ["کہانی", "कहानी", "kahani"],
    ["جنگل", "जंगल", "jangal"],
    ["دریا", "नदी", "darya"],
    ["اہم", "अहम", "aham"],
    ["نیا", "नया", "naya"],
    ["پرانا", "पुराना", "purana"],
    ["اچھا", "अच्छा", "acha"],
    ["برا", "बुरा", "bura"],
    ["بڑا", "बड़ा", "bara"],
    ["چھوٹا", "छोटा", "chota"],
    ["مشکل", "मुश्किल", "mushkil"],
    ["آسان", "आसान", "aasan"],
    ["خاموش", "खामोश", "khamosh"],
    ["خوش", "खुश", "khush"],
    ["آج", "आज", "aaj"],
    ["کل", "कल", "kal"],
    ["ہمیشہ", "हमेशा", "hamesha"],
    ["کبھی", "कभी", "kabhi"],
    ["ساتھ", "साथ", "saath"],
    ["سیکھنا", "सीखना", "seekhna"],
    ["سمجھنا", "समझना", "samajhna"],
    ["بولنا", "बोलना", "bolna"],
    ["دیکھنا", "देखना", "dekhna"],
    ["جاننا", "जानना", "janna"],
    ["سوچنا", "सोचना", "sochna"],
  ];

  const UR_TO_HI = new Map();
  const UR_TO_ROMAN = new Map();
  const HI_TO_UR = new Map();
  const HI_TO_ROMAN = new Map();
  const ROMAN_TO_UR = new Map();
  const ROMAN_TO_HI = new Map();

  for (const [ur, hi, rom] of LEXICON_TRIPLES) {
    if (!UR_TO_HI.has(ur)) UR_TO_HI.set(ur, hi);
    if (!UR_TO_ROMAN.has(ur)) UR_TO_ROMAN.set(ur, rom);
    if (!HI_TO_UR.has(hi)) HI_TO_UR.set(hi, ur);
    if (!HI_TO_ROMAN.has(hi)) HI_TO_ROMAN.set(hi, rom);
    if (!ROMAN_TO_UR.has(rom)) ROMAN_TO_UR.set(rom, ur);
    if (!ROMAN_TO_HI.has(rom)) ROMAN_TO_HI.set(rom, hi);
  }
  // Common Hindi formal synonyms -> Urdu equivalents
  HI_TO_UR.set("महत्वपूर्ण", "اہم");
  HI_TO_ROMAN.set("महत्वपूर्ण", "mahatvapurn");
  HI_TO_UR.set("समय", "وقت");
  HI_TO_ROMAN.set("समय", "samay");
  HI_TO_UR.set("शांत", "خاموش");
  HI_TO_ROMAN.set("शांत", "shaant");
  HI_TO_UR.set("निर्णय", "فیصلہ");
  HI_TO_ROMAN.set("निर्णय", "nirnay");
  HI_TO_UR.set("पुस्तक", "کتاب");
  HI_TO_ROMAN.set("पुस्तक", "pustak");

  // Phonetic Devanagari -> Roman & Urdu Nastaliq tables for OOV words
  const DEVA_VOWELS = {
    अ: ["a", "ا"], आ: ["aa", "آ"], इ: ["i", "ا"], ई: ["ee", "ای"],
    उ: ["u", "ا"], ऊ: ["oo", "او"], ए: ["e", "اے"], ऐ: ["ai", "اے"],
    ओ: ["o", "او"], औ: ["au", "او"], ऋ: ["ri", "ر"],
  };
  const DEVA_MATRAS = {
    "ा": ["a", "ا"], "ि": ["i", ""], "ी": ["i", "ی"],
    "ु": ["u", ""], "ू": ["oo", "و"], "े": ["e", "ے"],
    "ै": ["ai", "ے"], "ो": ["o", "و"], "ौ": ["au", "و"],
    "ृ": ["ri", "ر"], "ं": ["n", "ن"], "ँ": ["n", "ں"], "ः": ["h", "ہ"],
  };
  const DEVA_CONSONANTS = {
    क: ["k", "ک"], क़: ["q", "ق"], ख: ["kh", "کھ"], ख़: ["kh", "خ"],
    ग: ["g", "گ"], ग़: ["gh", "غ"], घ: ["gh", "گھ"], ङ: ["ng", "ن"],
    च: ["ch", "چ"], छ: ["chh", "چھ"], ज: ["j", "ج"], ज़: ["z", "ز"],
    झ: ["jh", "جھ"], ञ: ["ny", "ن"], ट: ["t", "ٹ"], ठ: ["th", "ٹھ"],
    ड: ["d", "ڈ"], ड़: ["r", "ڑ"], ढ: ["dh", "ڈھ"], ढ़: ["rh", "ڑھ"],
    ण: ["n", "ن"], त: ["t", "ت"], थ: ["th", "تھ"], द: ["d", "د"],
    ध: ["dh", "دھ"], न: ["n", "ن"], प: ["p", "پ"], फ: ["ph", "پھ"],
    फ़: ["f", "ف"], ब: ["b", "ب"], भ: ["bh", "بھ"], म: ["m", "م"],
    य: ["y", "ی"], र: ["r", "ر"], ल: ["l", "ل"], व: ["v", "و"],
    श: ["sh", "ش"], ष: ["sh", "ش"], स: ["s", "س"], ह: ["h", "ہ"],
  };

  // Phonetic Urdu Nastaliq -> Devanagari & Roman tables for OOV words
  const URDU_DIGRAPHS = {
    کھ: ["ख", "kh"], گھ: ["घ", "gh"], چھ: ["छ", "chh"], جھ: ["झ", "jh"],
    ٹھ: ["ठ", "th"], ڈھ: ["ढ", "dh"], تھ: ["थ", "th"], دھ: ["ध", "dh"],
    پھ: ["फ", "ph"], بھ: ["भ", "bh"], ڑھ: ["ढ़", "rh"],
  };
  const URDU_CHARS = {
    آ: ["आ", "aa"], ا: ["अ", "a"], ب: ["ब", "b"], پ: ["प", "p"],
    ت: ["त", "t"], ٹ: ["ट", "t"], ث: ["स", "s"], ج: ["ज", "j"],
    چ: ["च", "ch"], ح: ["ह", "h"], خ: ["ख़", "kh"], د: ["द", "d"],
    ڈ: ["ड", "d"], ذ: ["ज़", "z"], ر: ["र", "r"], ڑ: ["ड़", "r"],
    ز: ["ज़", "z"], ژ: ["ज़", "zh"], س: ["स", "s"], ش: ["श", "sh"],
    ص: ["स", "s"], ض: ["ज़", "z"], ط: ["त", "t"], ظ: ["ज़", "z"],
    ع: ["अ", "a"], غ: ["ग़", "gh"], ف: ["फ़", "f"], ق: ["क़", "q"],
    ک: ["क", "k"], گ: ["ग", "g"], ل: ["ल", "l"], م: ["म", "m"],
    ن: ["न", "n"], ں: ["ँ", "n"], و: ["ो", "o"], ہ: ["ह", "h"],
    ھ: ["ह", "h"], ء: ["", ""], ی: ["ी", "i"], ے: ["े", "e"],
  };

  function detectScript(text) {
    const s = String(text || "");
    if (/[\u0900-\u097F]/.test(s)) return "hindi";
    // Urdu-specific Nastaliq letters (ٹ ڈ ڑ ں ے ہ پ چ گ) distinguish Urdu from Arabic
    if (/[ٹڈڑںےہپچگھ]/.test(s)) return "urdu";
    if (/[\u0600-\u06FF]/.test(s)) return "arabic";
    return "latin";
  }

  function transliterateDevanagariWord(word, target) {
    const idx = target === "urdu" ? 1 : 0;
    const chars = Array.from(word.normalize("NFC"));
    let out = "";
    for (let i = 0; i < chars.length; i++) {
      // Combine consonant + nukta if split in NFD
      let ch = chars[i];
      if (chars[i + 1] === "\u093C") {
        ch = (ch + "\u093C").normalize("NFC");
        i += 1;
      }
      if (DEVA_VOWELS[ch]) {
        out += DEVA_VOWELS[ch][idx];
      } else if (DEVA_CONSONANTS[ch]) {
        out += DEVA_CONSONANTS[ch][idx];
        const next = chars[i + 1];
        if (next === "\u094D") {
          // Halant suppresses inherent vowel
          i += 1;
        } else if (next && DEVA_MATRAS[next]) {
          out += DEVA_MATRAS[next][idx];
          i += 1;
        } else if (target === "roman" && i < chars.length - 1) {
          // Schwa retained mid-word, deleted at word end
          out += "a";
        }
      } else if (DEVA_MATRAS[ch]) {
        out += DEVA_MATRAS[ch][idx];
      } else if (ch !== "\u094D") {
        out += ch;
      }
    }
    return out;
  }

  function transliterateUrduWord(word, target) {
    const idx = target === "roman" ? 1 : 0;
    const clean = word.replace(/[\u064B-\u065F\u0670\u0640]/g, "");
    let out = "";
    for (let i = 0; i < clean.length; i++) {
      const pair = clean.slice(i, i + 2);
      if (URDU_DIGRAPHS[pair]) {
        out += URDU_DIGRAPHS[pair][idx];
        i += 1;
        continue;
      }
      const ch = clean[i];
      if (ch === "ا" && i > 0) {
        out += target === "roman" ? "a" : "ा";
      } else if (URDU_CHARS[ch]) {
        out += URDU_CHARS[ch][idx];
      } else {
        out += ch;
      }
    }
    return out;
  }

  function convertSingleWord(word, srcScript, targetScript) {
    if (!word || targetScript === "native" || srcScript === targetScript) return word;
    const clean = word.replace(/[\u064B-\u065F\u0670\u0640]/g, "");

    if (srcScript === "hindi") {
      if (targetScript === "urdu") {
        return HI_TO_UR.get(clean) || transliterateDevanagariWord(clean, "urdu");
      }
      if (targetScript === "roman") {
        return HI_TO_ROMAN.get(clean) || transliterateDevanagariWord(clean, "roman");
      }
    } else if (srcScript === "urdu" || srcScript === "arabic") {
      if (targetScript === "hindi") {
        return UR_TO_HI.get(clean) || transliterateUrduWord(clean, "hindi");
      }
      if (targetScript === "roman") {
        return UR_TO_ROMAN.get(clean) || transliterateUrduWord(clean, "roman");
      }
    } else if (srcScript === "latin") {
      const lower = clean.toLowerCase();
      if (targetScript === "urdu") return ROMAN_TO_UR.get(lower) || word;
      if (targetScript === "hindi") return ROMAN_TO_HI.get(lower) || word;
    }
    return word;
  }

  /**
   * Converts a Hindustani (Urdu / Hindi / Roman) subtitle cue into the user's preferred script
   * ("native" | "urdu" | "hindi" | "roman") while preserving whitespace and adapting punctuation.
   */
  function convertHindustaniScript(text, targetScript) {
    if (!text || !targetScript || targetScript === "native") return String(text || "");
    const srcScript = detectScript(text);
    if (srcScript === targetScript) return String(text);

    const parts = String(text).match(/([\p{L}\p{M}]+|[^\p{L}\p{M}]+)/gu) || [String(text)];
    let converted = parts
      .map((part) => (/^[\p{L}\p{M}]/u.test(part) ? convertSingleWord(part, srcScript, targetScript) : part))
      .join("");

    // Adapt sentence punctuation cleanly across scripts
    if (targetScript === "urdu") {
      converted = converted.replace(/।/g, "۔").replace(/\?/g, "؟");
    } else if (targetScript === "hindi") {
      converted = converted.replace(/۔/g, "।").replace(/؟/g, "?");
    } else if (targetScript === "roman") {
      converted = converted.replace(/[।۔]/g, ".").replace(/؟/g, "?");
    }
    return converted;
  }

  /**
   * Cross-script lookup helper: given any word in Urdu, Hindi, or Roman Urdu,
   * returns equivalent normalized forms in the target source language script!
   */
  function getCrossScriptEquivalents(word, targetLang) {
    if (!word) return [];
    const src = detectScript(word);
    const out = [];
    if (targetLang === "ur" && src !== "urdu") {
      const u = convertSingleWord(word, src, "urdu");
      if (u && u !== word) out.push(u);
    } else if (targetLang === "hi" && src !== "hindi") {
      const h = convertSingleWord(word, src, "hindi");
      if (h && h !== word) out.push(h);
    }
    return out;
  }

  const exported = {
    detectScript,
    convertHindustaniScript,
    getCrossScriptEquivalents,
  };

  if (typeof global !== "undefined") {
    global.DeutschStream = global.DeutschStream || {};
    global.DeutschStream.ScriptBridge = exported;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
