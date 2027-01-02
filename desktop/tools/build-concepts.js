"use strict";

/**
 * Generates and validates `desktop/data/concepts.json` — the 7-language Universal Concept Hub
 * powering all 42 ordered language pairs (EN, DE, ES, IT, UR, HI, AR) with shared WSD polysemy!
 */

const fs = require("fs");
const path = require("path");

const OUT_PATH = path.resolve(__dirname, "..", "data", "concepts.json");

// Compact row helper:
// f(word, article?, inflections?)
const f = (word, article = "", inflections = undefined) =>
  inflections && inflections.length > 0 ? { word, article, inflections } : article ? { word, article } : { word };

const CONCEPTS = [
  // ==========================================================================
  // POLYSEMOUS CONCEPTS (Shared Context-Aware WSD across ALL 42 pairs!)
  // ==========================================================================
  {
    id: "c:bank_finance",
    pos: "noun",
    rank: 65,
    gloss: "financial bank",
    contextHints: {
      en: ["money", "account", "loan", "pay", "cash", "credit", "dollar", "euro", "rob"],
      de: ["geld", "konto", "kredit", "zahlen", "euro"],
      es: ["dinero", "cuenta", "préstamo", "pagar", "efectivo"],
      it: ["soldi", "conto", "prestito", "pagare"],
      ur: ["پیسہ", "پیسے", "اکاؤنٹ", "قرض"],
      hi: ["पैसा", "पैसे", "खाता", "कर्ज़"],
      ar: ["مال", "حساب", "قرض", "نقود"],
    },
    forms: {
      en: f("bank", "", ["banks"]),
      de: f("Bank", "die", ["Banken"]),
      es: f("banco", "el", ["bancos"]),
      it: f("banca", "la", ["banche"]),
      ur: f("بینک"),
      hi: f("बैंक"),
      ar: f("بنك", "", ["مصرف"]),
    },
  },
  {
    id: "c:bank_river",
    pos: "noun",
    rank: 75,
    gloss: "river bank",
    contextHints: {
      en: ["river", "water", "lake", "boat", "swim", "shore", "muddy", "bridge", "fish"],
      de: ["fluss", "wasser", "see", "boot", "brücke"],
      es: ["río", "agua", "lago", "barco", "puente"],
      it: ["fiume", "acqua", "lago", "barca", "ponte"],
      ur: ["دریا", "پانی", "کشتی", "پل"],
      hi: ["नदी", "पानी", "नाव", "पुल"],
      ar: ["نهر", "ماء", "قارب", "جسر"],
    },
    forms: {
      en: f("bank", "", ["riverbank"]),
      de: f("Ufer", "das", ["Ufern"]),
      es: f("orilla", "la", ["orillas"]),
      it: f("riva", "la", ["rive"]),
      ur: f("کنارہ"),
      hi: f("किनारा"),
      ar: f("ضفه", "", ["ضفة"]),
    },
  },
  {
    id: "c:tomorrow",
    pos: "adv",
    rank: 14,
    gloss: "tomorrow (future)",
    contextHints: {
      ur: ["گا", "گی", "گے", "ہوگا", "ہوگی", "آؤں", "جائیں", "کریں", "hoga"],
      hi: ["होगा", "होगी", "करेंगे", "जाएंगे", "आएगा", "मिलेगा"],
      en: ["will", "going", "meet", "morning", "next"],
      de: ["werde", "wird", "werden"],
      es: ["mañana", "será", "vamos"],
      it: ["sarà", "andremo"],
      ar: ["سوف", "سيكون"],
    },
    forms: {
      en: f("tomorrow"),
      de: f("morgen"),
      es: f("mañana"),
      it: f("domani"),
      ur: f("کل", "", ["kal"]),
      hi: f("कल"),
      ar: f("غدا"),
    },
  },
  {
    id: "c:yesterday",
    pos: "adv",
    rank: 16,
    gloss: "yesterday (past)",
    contextHints: {
      ur: ["تھا", "تھی", "تھے", "گیا", "آیا", "ہوا", "ہوئی", "کیا", "tha", "gaya", "hui"],
      hi: ["था", "थी", "थे", "हुआ", "हुई", "गया", "आया", "किया"],
      en: ["was", "were", "did", "went", "had", "saw"],
      de: ["war", "waren", "hatte"],
      es: ["fue", "estaba", "hizo"],
      it: ["era", "stato", "fatto"],
      ar: ["كان", "كانت"],
    },
    forms: {
      en: f("yesterday"),
      de: f("gestern"),
      es: f("ayer"),
      it: f("ieri"),
      ur: f("کل", "", ["kal"]),
      hi: f("कल"),
      ar: f("امس"),
    },
  },
  {
    id: "c:right_correct",
    pos: "adj",
    rank: 42,
    gloss: "correct",
    contextHints: {
      en: ["answer", "wrong", "decision", "choice", "true", "correct", "you're", "is", "are"],
      de: ["antwort", "falsch", "entscheidung"],
      es: ["respuesta", "decisión", "verdad"],
      it: ["risposta", "decisione", "verità"],
      ur: ["جواب", "فیصلہ", "سچ"],
      hi: ["जवाब", "फैसला", "सच"],
      ar: ["جواب", "قرار", "حقيقه"],
    },
    forms: {
      en: f("right", "", ["correct"]),
      de: f("richtig"),
      es: f("correcto", "", ["correcta"]),
      it: f("giusto", "", ["giusta"]),
      ur: f("صحیح", "", ["sahi"]),
      hi: f("सही"),
      ar: f("صحيح", "", ["صحيحه"]),
    },
  },
  {
    id: "c:right_direction",
    pos: "adv",
    rank: 48,
    gloss: "direction (right)",
    contextHints: {
      en: ["turn", "left", "hand", "side", "corner", "street", "road"],
      de: ["links", "hand", "seite", "straße"],
      es: ["izquierda", "mano", "lado", "calle"],
      it: ["sinistra", "mano", "lato", "strada"],
      ur: ["بائیں", "ہاتھ", "طرف", "راستہ"],
      hi: ["बाएं", "हाथ", "तरफ़", "रास्ता"],
      ar: ["يسار", "يد", "طريق"],
    },
    prevHints: { en: ["turn", "go", "to", "on", "your"] },
    forms: {
      en: f("right"),
      de: f("rechts"),
      es: f("derecha", "la"),
      it: f("destra", "la"),
      ur: f("دائیں", "", ["dayen"]),
      hi: f("दाएं"),
      ar: f("يمين"),
    },
  },
  {
    id: "c:watch_verb",
    pos: "verb",
    rank: 52,
    gloss: "to watch",
    contextHints: {
      en: ["movie", "film", "tv", "show", "video", "game", "screen"],
    },
    forms: {
      en: f("watch", "", ["watching", "watched", "watches"]),
      de: f("schauen", "", ["schaut", "geschaut"]),
      es: f("mirar", "", ["mira", "mirando"]),
      it: f("guardare", "", ["guarda", "guardando"]),
      ur: f("دیکھنا", "", ["dekhna", "دیکھو"]),
      hi: f("देखना", "", ["देखो", "देख"]),
      ar: f("شاهد", "", ["يشاهد", "مشاهده"]),
    },
  },
  {
    id: "c:watch_noun",
    pos: "noun",
    rank: 68,
    gloss: "wristwatch",
    contextHints: {
      en: ["wrist", "time", "broken", "gold", "silver", "stopped", "battery"],
    },
    prevHints: { en: ["my", "your", "his", "her", "a", "the", "gold", "new"] },
    forms: {
      en: f("watch", "", ["watches", "clock"]),
      de: f("Uhr", "die", ["Uhren"]),
      es: f("reloj", "el", ["relojes"]),
      it: f("orologio", "l'", ["orologi"]),
      ur: f("گھڑی", "", ["ghari"]),
      hi: f("घड़ी"),
      ar: f("ساعه", "", ["ساعة", "ساعات"]),
    },
  },
  {
    id: "c:cold_temp",
    pos: "adj",
    rank: 58,
    gloss: "low temperature",
    contextHints: {
      en: ["water", "weather", "winter", "snow", "wind", "ice", "outside", "night"],
    },
    forms: {
      en: f("cold", "", ["colder", "coldest"]),
      de: f("kalt", "", ["kalte", "kälter"]),
      es: f("frío", "", ["fría"]),
      it: f("freddo", "", ["fredda"]),
      ur: f("ٹھنڈا", "", ["thanda", "ٹھنڈی", "سرد"]),
      hi: f("ठंडा", "", ["ठंडी", "सर्द"]),
      ar: f("بارد", "", ["بارده"]),
    },
  },
  {
    id: "c:cold_illness",
    pos: "noun",
    rank: 78,
    gloss: "illness (cold)",
    contextHints: {
      en: ["caught", "sick", "fever", "cough", "doctor", "medicine", "terrible"],
    },
    prevHints: { en: ["a", "bad", "terrible"] },
    forms: {
      en: f("cold"),
      de: f("Erkältung", "die"),
      es: f("resfriado", "el"),
      it: f("raffreddore", "il"),
      ur: f("زکام", "", ["zukam"]),
      hi: f("जुकाम", "", ["ज़ुकाम"]),
      ar: f("زكام", "", ["برد"]),
    },
  },

  // ==========================================================================
  // CORE CONVERSATIONAL MOVIE VOCABULARY (ALL 7 LANGUAGES!)
  // ==========================================================================
  { id: "c:time", pos: "noun", rank: 10, forms: { en: f("time", "", ["times"]), de: f("Zeit", "die", ["Zeiten"]), es: f("tiempo", "el"), it: f("tempo", "il"), ur: f("وقت", "", ["waqt"]), hi: f("समय", "", ["वक़्त", "वक्त"]), ar: f("وقت", "", ["اوقات"]) } },
  { id: "c:today", pos: "adv", rank: 11, forms: { en: f("today"), de: f("heute"), es: f("hoy"), it: f("oggi"), ur: f("آج", "", ["aaj"]), hi: f("आज"), ar: f("اليوم") } },
  { id: "c:day", pos: "noun", rank: 12, forms: { en: f("day", "", ["days"]), de: f("Tag", "der", ["Tage", "Tagen"]), es: f("día", "el", ["días"]), it: f("giorno", "il", ["giorni"]), ur: f("دن", "", ["din"]), hi: f("दिन"), ar: f("يوم", "", ["ايام"]) } },
  { id: "c:house", pos: "noun", rank: 13, forms: { en: f("house", "", ["houses", "home"]), de: f("Haus", "das", ["Häuser", "Hause"]), es: f("casa", "la", ["casas"]), it: f("casa", "la", ["case"]), ur: f("گھر", "", ["ghar"]), hi: f("घर"), ar: f("بيت", "", ["منزل", "بيوت"]) } },
  { id: "c:book", pos: "noun", rank: 15, forms: { en: f("book", "", ["books"]), de: f("Buch", "das", ["Bücher"]), es: f("libro", "el", ["libros"]), it: f("libro", "il", ["libri"]), ur: f("کتاب", "", ["kitab", "کتابیں"]), hi: f("किताब", "", ["पुस्तक", "किताबें"]), ar: f("كتاب", "", ["كتب"]) } },
  { id: "c:decision", pos: "noun", rank: 17, forms: { en: f("decision", "", ["decisions"]), de: f("Entscheidung", "die", ["Entscheidungen"]), es: f("decisión", "la", ["decisiones"]), it: f("decisione", "la", ["decisioni"]), ur: f("فیصلہ", "", ["faisla"]), hi: f("फैसला", "", ["निर्णय"]), ar: f("قرار", "", ["قرارات"]) } },
  { id: "c:water", pos: "noun", rank: 18, forms: { en: f("water"), de: f("Wasser", "das"), es: f("agua", "el"), it: f("acqua", "l'"), ur: f("پانی", "", ["pani"]), hi: f("पानी", "", ["जल"]), ar: f("ماء", "", ["مياه"]) } },
  { id: "c:important", pos: "adj", rank: 19, forms: { en: f("important"), de: f("wichtig", "", ["wichtige", "wichtigen"]), es: f("importante", "", ["importantes"]), it: f("importante", "", ["importanti"]), ur: f("اہم", "", ["aham", "ضروری"]), hi: f("महत्वपूर्ण", "", ["अहम", "ज़रूरी", "जरूरी"]), ar: f("مهم", "", ["مهمه"]) } },
  { id: "c:friend", pos: "noun", rank: 20, forms: { en: f("friend", "", ["friends"]), de: f("Freund", "der", ["Freunde", "Freundin"]), es: f("amigo", "el", ["amigos", "amiga"]), it: f("amico", "l'", ["amici", "amica"]), ur: f("دوست", "", ["dost", "دوستوں"]), hi: f("दोस्त", "", ["मित्र", "दोस्तों"]), ar: f("صديق", "", ["اصدقاء"]) } },
  { id: "c:city", pos: "noun", rank: 21, forms: { en: f("city", "", ["cities", "town"]), de: f("Stadt", "die", ["Städte"]), es: f("ciudad", "la", ["ciudades"]), it: f("città", "la"), ur: f("شہر", "", ["shehar"]), hi: f("शहर", "", ["नगर"]), ar: f("مدينه", "", ["مدن"]) } },
  { id: "c:life", pos: "noun", rank: 22, forms: { en: f("life", "", ["lives"]), de: f("Leben", "das"), es: f("vida", "la", ["vidas"]), it: f("vita", "la"), ur: f("زندگی", "", ["zindagi"]), hi: f("ज़िंदगी", "", ["जीवन", "जिंदगी"]), ar: f("حياه") } },
  { id: "c:world", pos: "noun", rank: 23, forms: { en: f("world"), de: f("Welt", "die"), es: f("mundo", "el"), it: f("mondo", "il"), ur: f("دنیا", "", ["dunya"]), hi: f("दुनिया", "", ["संसार"]), ar: f("عالم", "", ["دنيا"]) } },
  { id: "c:morning", pos: "noun", rank: 24, forms: { en: f("morning", "", ["mornings"]), de: f("Morgen", "der"), es: f("mañana", "la"), it: f("mattina", "la"), ur: f("صبح", "", ["subah"]), hi: f("सुबह"), ar: f("صباح") } },
  { id: "c:night", pos: "noun", rank: 25, forms: { en: f("night", "", ["nights"]), de: f("Nacht", "die", ["Nächte"]), es: f("noche", "la", ["noches"]), it: f("notte", "la", ["notti"]), ur: f("رات", "", ["raat"]), hi: f("रात"), ar: f("ليل", "", ["ليله"]) } },
  { id: "c:year", pos: "noun", rank: 26, forms: { en: f("year", "", ["years"]), de: f("Jahr", "das", ["Jahre", "Jahren"]), es: f("año", "el", ["años"]), it: f("anno", "l'", ["anni"]), ur: f("سال", "", ["saal"]), hi: f("साल", "", ["वर्ष"]), ar: f("سنه", "", ["عام", "سنوات"]) } },
  { id: "c:sun", pos: "noun", rank: 27, forms: { en: f("sun"), de: f("Sonne", "die"), es: f("sol", "el"), it: f("sole", "il"), ur: f("سورج", "", ["suraj"]), hi: f("सूरज", "", ["सूर्य"]), ar: f("شمس") } },
  { id: "c:moon", pos: "noun", rank: 28, forms: { en: f("moon"), de: f("Mond", "der"), es: f("luna", "la"), it: f("luna", "la"), ur: f("چاند", "", ["chaand"]), hi: f("चाँद", "", ["चांद"]), ar: f("قمر") } },
  { id: "c:rain", pos: "noun", rank: 29, forms: { en: f("rain"), de: f("Regen", "der"), es: f("lluvia", "la"), it: f("pioggia", "la"), ur: f("بارش", "", ["barish"]), hi: f("बारिश", "", ["वर्षा"]), ar: f("مطر") } },
  { id: "c:fire", pos: "noun", rank: 30, forms: { en: f("fire"), de: f("Feuer", "das"), es: f("fuego", "el"), it: f("fuoco", "il"), ur: f("آگ", "", ["aag"]), hi: f("आग"), ar: f("نار") } },
  { id: "c:road", pos: "noun", rank: 31, forms: { en: f("road", "", ["way", "path", "street"]), de: f("Weg", "der", ["Wege", "Straße"]), es: f("camino", "el", ["calle"]), it: f("strada", "la", ["strade"]), ur: f("راستہ", "", ["rasta"]), hi: f("रास्ता"), ar: f("طريق", "", ["شارع"]) } },
  { id: "c:door", pos: "noun", rank: 32, forms: { en: f("door", "", ["doors"]), de: f("Tür", "die", ["Türen"]), es: f("puerta", "la", ["puertas"]), it: f("porta", "la", ["porte"]), ur: f("دروازہ", "", ["darwaza"]), hi: f("दरवाज़ा", "", ["दरवाजा"]), ar: f("باب", "", ["ابواب"]) } },
  { id: "c:window", pos: "noun", rank: 33, forms: { en: f("window", "", ["windows"]), de: f("Fenster", "das"), es: f("ventana", "la", ["ventanas"]), it: f("finestra", "la", ["finestre"]), ur: f("کھڑکی", "", ["khirki"]), hi: f("खिड़की"), ar: f("نافذه", "", ["شباك"]) } },
  { id: "c:family", pos: "noun", rank: 34, forms: { en: f("family", "", ["families"]), de: f("Familie", "die", ["Familien"]), es: f("familia", "la", ["familias"]), it: f("famiglia", "la"), ur: f("خاندان", "", ["khandan"]), hi: f("परिवार"), ar: f("عائله", "", ["اسره"]) } },
  { id: "c:mother", pos: "noun", rank: 35, forms: { en: f("mother", "", ["mom"]), de: f("Mutter", "die"), es: f("madre", "la", ["mamá"]), it: f("madre", "la", ["mamma"]), ur: f("ماں", "", ["maa"]), hi: f("माँ", "", ["मां"]), ar: f("ام") } },
  { id: "c:father", pos: "noun", rank: 36, forms: { en: f("father", "", ["dad"]), de: f("Vater", "der"), es: f("padre", "el", ["papá"]), it: f("padre", "il", ["papà"]), ur: f("باپ", "", ["baap", "والد"]), hi: f("पिता", "", ["बाप"]), ar: f("اب") } },
  { id: "c:brother", pos: "noun", rank: 37, forms: { en: f("brother", "", ["brothers"]), de: f("Bruder", "der", ["Brüder"]), es: f("hermano", "el", ["hermanos"]), it: f("fratello", "il", ["fratelli"]), ur: f("بھائی", "", ["bhai"]), hi: f("भाई"), ar: f("اخ") } },
  { id: "c:sister", pos: "noun", rank: 38, forms: { en: f("sister", "", ["sisters"]), de: f("Schwester", "die", ["Schwestern"]), es: f("hermana", "la", ["hermanas"]), it: f("sorella", "la", ["sorelle"]), ur: f("بہن", "", ["behen"]), hi: f("बहन"), ar: f("اخت") } },
  { id: "c:man", pos: "noun", rank: 39, forms: { en: f("man", "", ["men"]), de: f("Mann", "der", ["Männer"]), es: f("hombre", "el", ["hombres"]), it: f("uomo", "l'", ["uomini"]), ur: f("آدمی", "", ["aadmi"]), hi: f("आदमी"), ar: f("رجل", "", ["رجال"]) } },
  { id: "c:woman", pos: "noun", rank: 40, forms: { en: f("woman", "", ["women"]), de: f("Frau", "die", ["Frauen"]), es: f("mujer", "la", ["mujeres"]), it: f("donna", "la", ["donne"]), ur: f("عورت", "", ["aurat"]), hi: f("औरत", "", ["महिला"]), ar: f("امراه", "", ["نساء"]) } },
  { id: "c:child", pos: "noun", rank: 41, forms: { en: f("child", "", ["children", "kid", "kids"]), de: f("Kind", "das", ["Kinder"]), es: f("niño", "el", ["niños", "niña"]), it: f("bambino", "il", ["bambini"]), ur: f("بچہ", "", ["bacha", "بچے"]), hi: f("बच्चा", "", ["बच्चे"]), ar: f("طفل", "", ["اطفال"]) } },
  { id: "c:language", pos: "noun", rank: 43, forms: { en: f("language", "", ["languages"]), de: f("Sprache", "die", ["Sprachen"]), es: f("idioma", "el", ["idiomas", "lengua"]), it: f("lingua", "la", ["lingue"]), ur: f("زبان", "", ["zuban"]), hi: f("भाषा"), ar: f("لغه", "", ["لغات"]) } },
  { id: "c:truth", pos: "noun", rank: 44, forms: { en: f("truth"), de: f("Wahrheit", "die"), es: f("verdad", "la"), it: f("verità", "la"), ur: f("سچ", "", ["sach"]), hi: f("सच", "", ["सत्य"]), ar: f("حقيقه") } },
  { id: "c:question", pos: "noun", rank: 45, forms: { en: f("question", "", ["questions"]), de: f("Frage", "die", ["Fragen"]), es: f("pregunta", "la", ["preguntas"]), it: f("domanda", "la", ["domande"]), ur: f("سوال", "", ["sawal"]), hi: f("सवाल", "", ["प्रश्न"]), ar: f("سؤال", "", ["اسئله"]) } },
  { id: "c:answer", pos: "noun", rank: 46, forms: { en: f("answer", "", ["answers"]), de: f("Antwort", "die", ["Antworten"]), es: f("respuesta", "la", ["respuestas"]), it: f("risposta", "la", ["risposte"]), ur: f("جواب", "", ["jawab"]), hi: f("जवाब", "", ["उत्तर"]), ar: f("جواب", "", ["اجابه"]) } },
  { id: "c:work", pos: "noun", rank: 47, forms: { en: f("work", "", ["job"]), de: f("Arbeit", "die"), es: f("trabajo", "el"), it: f("lavoro", "il"), ur: f("کام", "", ["kaam"]), hi: f("काम"), ar: f("عمل", "", ["شغل"]) } },
  { id: "c:money", pos: "noun", rank: 49, forms: { en: f("money", "", ["cash"]), de: f("Geld", "das"), es: f("dinero", "el"), it: f("soldi", "i"), ur: f("پیسہ", "", ["paisa", "پیسے"]), hi: f("पैसा", "", ["पैसे"]), ar: f("مال", "", ["نقود", "فلوس"]) } },
  { id: "c:food", pos: "noun", rank: 50, forms: { en: f("food", "", ["meal"]), de: f("Essen", "das"), es: f("comida", "la"), it: f("cibo", "il"), ur: f("کھانا", "", ["khana"]), hi: f("खाना", "", ["भोजन"]), ar: f("طعام", "", ["اكل"]) } },
  { id: "c:heart", pos: "noun", rank: 51, forms: { en: f("heart", "", ["hearts"]), de: f("Herz", "das", ["Herzen"]), es: f("corazón", "el"), it: f("cuore", "il"), ur: f("دل", "", ["dil"]), hi: f("दिल"), ar: f("قلب") } },
  { id: "c:voice", pos: "noun", rank: 53, forms: { en: f("voice", "", ["voices"]), de: f("Stimme", "die", ["Stimmen"]), es: f("voz", "la", ["voces"]), it: f("voce", "la", ["voci"]), ur: f("آواز", "", ["awaz"]), hi: f("आवाज़", "", ["आवाज"]), ar: f("صوت") } },
  { id: "c:dream", pos: "noun", rank: 54, forms: { en: f("dream", "", ["dreams"]), de: f("Traum", "der", ["Träume"]), es: f("sueño", "el", ["sueños"]), it: f("sogno", "il", ["sogni"]), ur: f("خواب", "", ["khwab"]), hi: f("सपना", "", ["ख्वाब"]), ar: f("حلم", "", ["احلام"]) } },
  { id: "c:hope", pos: "noun", rank: 55, forms: { en: f("hope"), de: f("Hoffnung", "die"), es: f("esperanza", "la"), it: f("speranza", "la"), ur: f("امید", "", ["umeed"]), hi: f("उम्मीद", "", ["आशा"]), ar: f("امل") } },
  { id: "c:love", pos: "noun", rank: 56, forms: { en: f("love"), de: f("Liebe", "die"), es: f("amor", "el"), it: f("amore", "l'"), ur: f("محبت", "", ["mohabbat", "پیار"]), hi: f("प्यार", "", ["प्रेम", "मोहब्बत"]), ar: f("حب") } },
  { id: "c:fear", pos: "noun", rank: 57, forms: { en: f("fear"), de: f("Angst", "die"), es: f("miedo", "el"), it: f("paura", "la"), ur: f("خوف", "", ["khauf", "ڈر"]), hi: f("डर"), ar: f("خوف") } },
  { id: "c:problem", pos: "noun", rank: 59, forms: { en: f("problem", "", ["problems"]), de: f("Problem", "das", ["Probleme"]), es: f("problema", "el", ["problemas"]), it: f("problema", "il", ["problemi"]), ur: f("مسئلہ", "", ["masla"]), hi: f("समस्या"), ar: f("مشكله") } },
  { id: "c:story", pos: "noun", rank: 60, forms: { en: f("story", "", ["stories", "history"]), de: f("Geschichte", "die", ["Geschichten"]), es: f("historia", "la", ["historias"]), it: f("storia", "la", ["storie"]), ur: f("کہانی", "", ["kahani"]), hi: f("कहानी"), ar: f("قصه") } },
  { id: "c:forest", pos: "noun", rank: 61, forms: { en: f("forest", "", ["woods"]), de: f("Wald", "der", ["Wälder"]), es: f("bosque", "el", ["bosques"]), it: f("foresta", "la"), ur: f("جنگل", "", ["jangal"]), hi: f("जंगल"), ar: f("غابه") } },
  { id: "c:river", pos: "noun", rank: 62, forms: { en: f("river", "", ["rivers"]), de: f("Fluss", "der", ["Flüsse"]), es: f("río", "el", ["ríos"]), it: f("fiume", "il", ["fiumi"]), ur: f("دریا", "", ["darya"]), hi: f("नदी"), ar: f("نهر") } },
  { id: "c:secret", pos: "noun", rank: 63, forms: { en: f("secret", "", ["secrets"]), de: f("Geheimnis", "das", ["Geheimnisse"]), es: f("secreto", "el", ["secretos"]), it: f("segreto", "il", ["segreti"]), ur: f("راز", "", ["raaz"]), hi: f("राज़", "", ["रहस्य"]), ar: f("سر", "", ["اسرار"]) } },
  { id: "c:light", pos: "noun", rank: 64, forms: { en: f("light", "", ["lights"]), de: f("Licht", "das", ["Lichter"]), es: f("luz", "la", ["luces"]), it: f("luce", "la", ["luci"]), ur: f("روشنی", "", ["roshni"]), hi: f("रोशनी", "", ["प्रकाश"]), ar: f("نور", "", ["ضوء"]) } },
  { id: "c:school", pos: "noun", rank: 66, forms: { en: f("school", "", ["schools"]), de: f("Schule", "die", ["Schulen"]), es: f("escuela", "la", ["escuelas"]), it: f("scuola", "la", ["scuole"]), ur: f("سکول", "", ["school", "مدرسہ"]), hi: f("स्कूल", "", ["विद्यालय"]), ar: f("مدرسه") } },
  { id: "c:music", pos: "noun", rank: 67, forms: { en: f("music"), de: f("Musik", "die"), es: f("música", "la"), it: f("musica", "la"), ur: f("موسیقی", "", ["mausiqi"]), hi: f("संगीत"), ar: f("موسيقي") } },
  { id: "c:car", pos: "noun", rank: 69, forms: { en: f("car", "", ["cars"]), de: f("Auto", "das", ["Autos"]), es: f("coche", "el", ["coches", "auto"]), it: f("macchina", "la", ["auto"]), ur: f("گاڑی", "", ["gari"]), hi: f("गाड़ी", "", ["कार"]), ar: f("سياره") } },
  { id: "c:train", pos: "noun", rank: 70, forms: { en: f("train", "", ["trains"]), de: f("Zug", "der", ["Züge"]), es: f("tren", "el", ["trenes"]), it: f("treno", "il", ["treni"]), ur: f("ٹرین", "", ["ریل"]), hi: f("ट्रेन", "", ["रेल"]), ar: f("قطار") } },
  { id: "c:hand", pos: "noun", rank: 71, forms: { en: f("hand", "", ["hands"]), de: f("Hand", "die", ["Hände"]), es: f("mano", "la", ["manos"]), it: f("mano", "la", ["mani"]), ur: f("ہاتھ", "", ["hath"]), hi: f("हाथ"), ar: f("يد", "", ["ايدي"]) } },
  { id: "c:eye", pos: "noun", rank: 72, forms: { en: f("eye", "", ["eyes"]), de: f("Auge", "das", ["Augen"]), es: f("ojo", "el", ["ojos"]), it: f("occhio", "l'", ["occhi"]), ur: f("آنکھ", "", ["aankh", "آنکھیں"]), hi: f("आँख", "", ["आंख", "आँखें"]), ar: f("عين", "", ["عيون"]) } },
  { id: "c:coffee", pos: "noun", rank: 73, forms: { en: f("coffee"), de: f("Kaffee", "der"), es: f("café", "el"), it: f("caffè", "il"), ur: f("کافی", "", ["coffee"]), hi: f("कॉफ़ी", "", ["कॉफी"]), ar: f("قهوه") } },
  { id: "c:bread", pos: "noun", rank: 74, forms: { en: f("bread"), de: f("Brot", "das"), es: f("pan", "el"), it: f("pane", "il"), ur: f("روٹی", "", ["roti"]), hi: f("रोटी"), ar: f("خبز") } },
  // Adjectives & Adverbs
  { id: "c:new", pos: "adj", rank: 25, forms: { en: f("new"), de: f("neu", "", ["neue", "neuen"]), es: f("nuevo", "", ["nueva", "nuevos"]), it: f("nuovo", "", ["nuova", "nuovi"]), ur: f("نیا", "", ["naya", "نئی", "نئے"]), hi: f("नया", "", ["नई", "नए"]), ar: f("جديد", "", ["جديده"]) } },
  { id: "c:old", pos: "adj", rank: 27, forms: { en: f("old"), de: f("alt", "", ["alte", "alten"]), es: f("viejo", "", ["vieja", "viejos"]), it: f("vecchio", "", ["vecchia"]), ur: f("پرانا", "", ["purana", "پرانی"]), hi: f("पुराना", "", ["पुरानी"]), ar: f("قديم", "", ["قديمه"]) } },
  { id: "c:good", pos: "adj", rank: 28, forms: { en: f("good"), de: f("gut", "", ["gute", "guten"]), es: f("bueno", "", ["buena", "buen"]), it: f("buono", "", ["buona"]), ur: f("اچھا", "", ["acha", "اچھی"]), hi: f("अच्छा", "", ["अच्छी"]), ar: f("جيد", "", ["جيده"]) } },
  { id: "c:bad", pos: "adj", rank: 30, forms: { en: f("bad"), de: f("schlecht", "", ["schlechte"]), es: f("malo", "", ["mala"]), it: f("cattivo", "", ["cattiva"]), ur: f("برا", "", ["bura", "بری"]), hi: f("बुरा", "", ["बुरी"]), ar: f("سيء") } },
  { id: "c:big", pos: "adj", rank: 32, forms: { en: f("big", "", ["large"]), de: f("groß", "", ["große", "großen"]), es: f("grande", "", ["grandes"]), it: f("grande", "", ["grandi"]), ur: f("بڑا", "", ["bara", "بڑی"]), hi: f("बड़ा", "", ["बड़ी"]), ar: f("كبير", "", ["كبيره"]) } },
  { id: "c:small", pos: "adj", rank: 34, forms: { en: f("small", "", ["little"]), de: f("klein", "", ["kleine", "kleinen"]), es: f("pequeño", "", ["pequeña"]), it: f("piccolo", "", ["piccola"]), ur: f("چھوٹا", "", ["chota", "چھوٹی"]), hi: f("छोटा", "", ["छोटी"]), ar: f("صغير", "", ["صغيره"]) } },
  { id: "c:difficult", pos: "adj", rank: 36, forms: { en: f("difficult", "", ["hard"]), de: f("schwierig", "", ["schwer"]), es: f("difícil", "", ["difíciles"]), it: f("difficile", "", ["difficili"]), ur: f("مشکل", "", ["mushkil"]), hi: f("मुश्किल", "", ["कठिन"]), ar: f("صعب", "", ["صعبه"]) } },
  { id: "c:easy", pos: "adj", rank: 38, forms: { en: f("easy", "", ["simple"]), de: f("einfach", "", ["leicht"]), es: f("fácil", "", ["fáciles"]), it: f("facile", "", ["facili"]), ur: f("آسان", "", ["aasan"]), hi: f("आसान", "", ["सरल"]), ar: f("سهل", "", ["سهله"]) } },
  { id: "c:quiet", pos: "adj", rank: 40, forms: { en: f("quiet", "", ["calm", "silent"]), de: f("ruhig", "", ["leise"]), es: f("tranquilo", "", ["tranquila"]), it: f("tranquillo", "", ["calmo"]), ur: f("خاموش", "", ["khamosh"]), hi: f("शांत", "", ["खामोश"]), ar: f("هادئ", "", ["هادئه"]) } },
  { id: "c:happy", pos: "adj", rank: 42, forms: { en: f("happy", "", ["glad"]), de: f("glücklich", "", ["froh"]), es: f("feliz", "", ["felices"]), it: f("felice", "", ["felici"]), ur: f("خوش", "", ["khush"]), hi: f("खुश"), ar: f("سعيد", "", ["سعيده"]) } },
  { id: "c:fast", pos: "adj", rank: 44, forms: { en: f("fast", "", ["quick"]), de: f("schnell"), es: f("rápido", "", ["rápida"]), it: f("veloce"), ur: f("تیز", "", ["tez"]), hi: f("तेज़", "", ["तेज"]), ar: f("سريع", "", ["سريعه"]) } },
  { id: "c:beautiful", pos: "adj", rank: 46, forms: { en: f("beautiful", "", ["pretty"]), de: f("schön", "", ["schöne"]), es: f("hermoso", "", ["hermosa", "bonito"]), it: f("bello", "", ["bella"]), ur: f("خوبصورت", "", ["khoobsurat"]), hi: f("सुंदर", "", ["खूबसूरत"]), ar: f("جميل", "", ["جميله"]) } },
  { id: "c:always", pos: "adv", rank: 21, forms: { en: f("always"), de: f("immer"), es: f("siempre"), it: f("sempre"), ur: f("ہمیشہ", "", ["hamesha"]), hi: f("हमेशा"), ar: f("دائما") } },
  { id: "c:together", pos: "adv", rank: 33, forms: { en: f("together"), de: f("zusammen"), es: f("juntos", "", ["juntas"]), it: f("insieme"), ur: f("ساتھ", "", ["saath"]), hi: f("साथ"), ar: f("معا") } },
  // Verbs
  { id: "c:learn", pos: "verb", rank: 35, forms: { en: f("learn", "", ["learning", "learned"]), de: f("lernen", "", ["lernt", "gelernt"]), es: f("aprender", "", ["aprende", "aprendiendo"]), it: f("imparare", "", ["impara"]), ur: f("سیکھنا", "", ["seekhna", "سیکھ"]), hi: f("सीखना", "", ["सीख"]), ar: f("تعلم", "", ["نتعلم", "يتعلم"]) } },
  { id: "c:understand", pos: "verb", rank: 37, forms: { en: f("understand", "", ["understood"]), de: f("verstehen", "", ["versteht", "verstanden"]), es: f("entender", "", ["entiendo", "comprender"]), it: f("capire", "", ["capisco"]), ur: f("سمجھنا", "", ["samajhna"]), hi: f("समझना"), ar: f("فهم", "", ["افهم", "نفهم"]) } },
  { id: "c:speak", pos: "verb", rank: 39, forms: { en: f("speak", "", ["talk", "speaking", "spoke"]), de: f("sprechen", "", ["spricht", "gesprochen"]), es: f("hablar", "", ["habla", "hablando"]), it: f("parlare", "", ["parla", "parlando"]), ur: f("بولنا", "", ["bolna"]), hi: f("बोलना"), ar: f("تكلم", "", ["يتكلم"]) } },
  { id: "c:know", pos: "verb", rank: 41, forms: { en: f("know", "", ["knew", "known"]), de: f("wissen", "", ["weiß", "gewusst"]), es: f("saber", "", ["sabe", "conocer"]), it: f("sapere", "", ["so", "conoscere"]), ur: f("جاننا", "", ["janna"]), hi: f("जानना"), ar: f("عرف", "", ["اعرف", "يعرف"]) } },
  { id: "c:think", pos: "verb", rank: 43, forms: { en: f("think", "", ["thinking", "thought"]), de: f("denken", "", ["denkt", "gedacht"]), es: f("pensar", "", ["pienso", "pensando"]), it: f("pensare", "", ["penso"]), ur: f("سوچنا", "", ["sochna"]), hi: f("सोचना"), ar: f("فكر", "", ["افكر", "يفكر"]) } },
  { id: "c:make", pos: "verb", rank: 45, forms: { en: f("make", "", ["making", "made", "do"]), de: f("machen", "", ["macht", "gemacht"]), es: f("hacer", "", ["hace", "haciendo"]), it: f("fare", "", ["fa", "facendo"]), ur: f("بنانا", "", ["banana", "کرنا"]), hi: f("बनाना", "", ["करना"]), ar: f("صنع", "", ["يفعل"]) } },
  { id: "c:see", pos: "verb", rank: 47, forms: { en: f("see", "", ["seeing", "saw", "seen"]), de: f("sehen", "", ["sieht", "gesehen"]), es: f("ver", "", ["veo", "viendo"]), it: f("vedere", "", ["vedo"]), ur: f("دیکھنا", "", ["dekhna"]), hi: f("देखना"), ar: f("راى", "", ["ارى", "يرى"]) } },
  { id: "c:read", pos: "verb", rank: 50, forms: { en: f("read", "", ["reading"]), de: f("lesen", "", ["liest", "gelesen"]), es: f("leer", "", ["lee", "leyendo"]), it: f("leggere", "", ["legge"]), ur: f("پڑھنا", "", ["parhna"]), hi: f("पढ़ना"), ar: f("قرا", "", ["يقرا", "اقرا"]) } },
  { id: "c:write", pos: "verb", rank: 52, forms: { en: f("write", "", ["writing", "wrote"]), de: f("schreiben", "", ["schreibt", "geschrieben"]), es: f("escribir", "", ["escribe"]), it: f("scrivere", "", ["scrive"]), ur: f("لکھنا", "", ["likhna"]), hi: f("लिखना"), ar: f("كتب", "", ["يكتب", "اكتب"]) } },
  { id: "c:help", pos: "verb", rank: 54, forms: { en: f("help", "", ["helping", "helped"]), de: f("helfen", "", ["hilft", "geholfen"]), es: f("ayudar", "", ["ayuda"]), it: f("aiutare", "", ["aiuta"]), ur: f("مدد", "", ["madad"]), hi: f("मदद", "", ["सहायता"]), ar: f("ساعد", "", ["مساعده", "يساعد"]) } },
];

function buildConceptsFile(outPath = OUT_PATH) {
  const payload = {
    version: 2,
    languages: ["en", "de", "es", "it", "ur", "hi", "ar"],
    conceptCount: CONCEPTS.length,
    pairCount: 7 * 6,
    concepts: CONCEPTS,
  };
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), "utf8");
  console.log(`Built Universal Concept Hub: ${CONCEPTS.length} concepts -> 42 language pairs (${outPath})`);
  return payload;
}

if (require.main === module) {
  buildConceptsFile();
}

module.exports = { CONCEPTS, buildConceptsFile };
