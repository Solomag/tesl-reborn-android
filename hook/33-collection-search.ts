  // Reborn 1.4.0 collection search (TeslRebornPlugin.Patch.Collection):
  // words match a card's name, text, keywords, types, mechanics, colour and
  // the first letters of its name; "#guard" / "k:" keyword, "@" / "t:" type,
  // "!" / "m:" mechanic, "/" / "a:" initials, "$" / "c:" class or house
  // ("$hlaalu", "c:battlemage"); a leading "-" excludes. Every word must hold.
  // BEGIN android-ui: collection-search
  const COLLECTION_QUERY_PREFIXES = [["#","keyword"],["k:","keyword"],["@","subtype"],["t:","subtype"],
    ["!","mechanic"],["m:","mechanic"],["/","abbreviation"],["a:","abbreviation"],["$","class"],["c:","class"]];
  // Attribute subtypes: 9 Strength, 10 Intelligence, 11 Willpower, 12 Agility, 13 Endurance.
  const COLLECTION_CLASSES = [["archer",[9,12]],["assassin",[10,12]],["battlemage",[9,10]],["crusader",[9,11]],
    ["mage",[10,11]],["monk",[11,12]],["scout",[12,13]],["sorcerer",[10,13]],["spellsword",[11,13]],["warrior",[9,13]],
    ["redoran",[9,11,13]],["telvanni",[10,12,13]],["hlaalu",[9,11,12]],["tribunal",[10,11,13]],["dagoth",[9,10,12]],
    ["ebonheart",[9,12,13]],["daggerfall",[9,10,13]],["dominion",[10,11,12]],["guildsworn",[9,10,11]],["empire",[11,12,13]]];
  function parseCollectionQuery(value) {
    const terms = [];
    for (const word of String(value || "").toLowerCase().split(" ")) {
      const excluded = word.startsWith("-"), text = excluded ? word.slice(1) : word;
      if (!text) continue;
      let type = "term", start = 0;
      for (const [prefix, kind] of COLLECTION_QUERY_PREFIXES)
        if (text.startsWith(prefix)) { type = kind; start = prefix.length; break; }
      terms.push({excluded, keyword: text.slice(start), type});
    }
    return terms;
  }
  const someIn = (set, test) => { for (const value of set) if (test(value)) return true; return false; };
  // card: {subtypes: number[], meta(): metadata, premium, unique, isNew(), double()};
  // words: the localized "premium", "unique", "new" and "double".
  function collectionCardMatches(terms, card, words) {
    let meta = null;
    const m = () => meta || (meta = card.meta());
    const keyword = q => m().keywords.has(q) || someIn(m().keywords, k => k.indexOf(q) === 0);
    const tokens = q => someIn(m().tokens, t => t.includes(q));
    const subtype = q => m().subTypes.has(q) || someIn(m().subTypes, s => s.includes(q)) || (card.subtypes.includes(84) && tokens(q));
    const abbreviation = q => m().abbreviation === q;
    function className(q) {
      const entry = COLLECTION_CLASSES.find(([name]) => name.startsWith(q));
      if (!entry) return false;
      const wanted = entry[1];
      return wanted.every(s => card.subtypes.includes(s))
        && card.subtypes.filter(s => s >= 9 && s <= 14).length === wanted.length;
    }
    function term(q) {
      if (card.premium && words.premium.includes(q)) return true;
      if (card.unique && words.unique.includes(q)) return true;
      if (words.isNew.includes(q) && card.isNew()) return true;
      if (words.double.includes(q) && card.double()) return true;
      if (abbreviation(q) || keyword(q)) return true;
      if (q.length < 3) return false;
      const x = m();
      return x.name.includes(q) || x.description.includes(q) || x.icons.has(q) || subtype(q) || tokens(q);
    }
    const test = {keyword, subtype, abbreviation, term, class: className,
      mechanic: q => m().mechanics.has(q) || someIn(m().mechanics, s => s.includes(q))};
    for (const t of terms) if (test[t.type](t.keyword) === t.excluded) return false;
    return true;
  }
  // Search text as the game's own sprite tags carry it: <sprite name="iconStrength">.
  const COLLECTION_ICON_KEYS = {iconStrength:"Glossary.Strength.Name", iconIntelligence:"Glossary.Intelligence.Name",
    iconWillpower:"Glossary.Willpower.Name", iconAgility:"Glossary.Agility.Name", iconEndurance:"Glossary.Endurance.Name",
    iconNeutral:"Glossary.Neutral.Name"};
  function collectionDescriptionIcons(fixedUp) {
    const keys = [];
    for (const match of String(fixedUp || "").matchAll(/(?<=sprite name+)=(?:["']?([^"'>=]*)["']?)/g))
      if (COLLECTION_ICON_KEYS[match[1]]) keys.push(COLLECTION_ICON_KEYS[match[1]]);
    return keys;
  }
  const collectionInitials = name => name.split(" ").filter(w => w.length > 1).map(w => w[0]).join("").toLowerCase();
  const collectionPlain = text => String(text || "").replace(/<[^>]*>/gi, "").toLowerCase();
  // END android-ui: collection-search

  section("collection search (Reborn 1.4.0)", () => {
    const searchText = cls(img, "CollectionFilterSearchText");
    const visible = searchText.method("IsCardVisibleInFilter", 3), changed = searchText.method("OnInputTextChanged", 1);
    const localization = cls(img, "LocalizationManager"), currentLanguage = localization.method("get_CurrentLanguage", 0);
    localization.method("GetText", 1); localization.method("TryGetText", 2);
    const fixUp = cls(img, "DynamicTextUtilities").methods.find(x => x.name === "GetFixedUpCardDescription"
      && x.parameterCount === 1 && x.parameters[0].type.name === "System.String");
    const keywordKey = cls(img, "CardHangersController").method("GetKeywordTitleLocKey", 1);
    const ownedAndNew = cls(img, "UIDeckUtils").method("IsCardTypeOwnedAndNew", 2);
    const gameManager = cls(img, "SPTESL.GameManager"), lookUp = gameManager.method("LookUpCardDefinition", 1);
    const boolAttribute = cls(img, "SPTESL.BoolAttribute"), intAttribute = cls(img, "SPTESL.IntAttribute");
    const enumNames = name => {
      const names = new Map();
      for (const f of cls(img, name).fields) if (f.isStatic && f.isLiteral) names.set(enumVal(f.value), f.name);
      return names;
    };
    const subtypeNames = enumNames("SPTESL.CardSubtype"), mechanicNames = enumNames("SPTESL.UIGameMechanicTypes");
    log(`collection search: ${subtypeNames.size} subtypes, ${mechanicNames.size} mechanics`);

    // The manager and its bound methods, taken again with each new query.
    let lm: any = null, lmGetText: any = null, lmTryGetText: any = null, gm: any = null;
    const text = key => String((lmGetText.invoke(Il2Cpp.string(key)) as Il2Cpp.String)?.content || "");
    function tryText(key) {
      const out = (Il2Cpp as any).reference(Il2Cpp.string(""));
      if (!lmTryGetText.invoke(Il2Cpp.string(key), out)) return null;
      return String((out.value as Il2Cpp.String)?.content || "");
    }
    const str = (o, name) => String((o.field(name).value as Il2Cpp.String)?.content || "");
    const rawKey = (o, name) => { const v = o.field(name).value as any; return isNull(v) ? "" : str(v, "RawKey"); };
    function listItems(list) {
      if (isNull(list)) return [];
      const size = Number(list.field("_size").value), items = list.field("_items").value as Il2Cpp.Array<any>, out = [];
      for (let i = 0; i < size; i++) out.push(items.get(i));
      return out;
    }
    const subtypesOf = o => listItems(o.field("Subtypes").value).map(enumVal);
    const squash = s => s.replace(/ /g, "").toLowerCase();

    function metadata(card, id, cardSubtypes) {
      const nameKey = rawKey(card, "NameKey"), name = (nameKey ? text(nameKey) : str(card, "Name")).toLowerCase();
      const descriptionKey = rawKey(card, "DescriptionKey");
      const fixedUp = String((fixUp.invoke(Il2Cpp.string(descriptionKey ? text(descriptionKey) : str(card, "Description"))) as Il2Cpp.String)?.content || "");
      const icons = new Set(collectionDescriptionIcons(fixedUp).map(key => text(key).toLowerCase()));
      const keywords = new Set<string>();
      for (const attribute of listItems(card.field("EntityAttributes").value)) {
        if (isNull(attribute)) continue;
        const klass = attribute.class, is = k => klass.handle.equals(k.handle) || klass.isSubclassOf(k, false);
        const on = is(boolAttribute) ? !!attribute.field("Value").value
          : is(intAttribute) ? Number(attribute.field("Value").value) > 0 : false;
        if (!on) continue;
        const key = String((keywordKey.invoke(attribute.field("Name").value) as Il2Cpp.String)?.content || "");
        if (key) keywords.add(squash(text(key)));
      }
      const subTypes = new Set<string>();
      let definition: any = null;
      try { definition = gm.method(lookUp.name, 1).overload("System.Int32").invoke(id); } catch (_) {}
      for (const s of [...(isNull(definition) ? [] : subtypesOf(definition)), ...cardSubtypes]) {
        if (s >= 7 && s <= 14) continue;
        let n = (subtypeNames.get(s) || String(s)).replace(/_/g, "");
        n = n[0].toUpperCase() + n.slice(1);
        const found = tryText("enum.hydra.enums.Subtypes." + n)
          ?? (s === 3 ? tryText("enum.hydra.enums.CardTypes.Spell") : s === 5 ? tryText("enum.hydra.enums.CardTypes.Enchantment") : null);
        if (found != null) subTypes.add(squash(found));
      }
      const kind = str(card, "Definition");
      if (kind) { const found = tryText("gameterm." + kind) ?? tryText("enum.hydra.enums.CardTypes." + kind); if (found != null) subTypes.add(squash(found)); }
      const mechanics = new Set<string>();
      for (const entry of listItems(card.field("MechanicsEntries").value)) {
        if (isNull(entry)) continue;
        const found = tryText("gameterm." + (mechanicNames.get(enumVal(entry.field("MechanicType").value)) || ""));
        if (found != null) mechanics.add(squash(found));
      }
      const tokens = new Set<string>();
      const tokenKey = nameKey === "2020.Cards.SmugglerUnderboss.Name" ? "2020.Cards.SmugglerUnderboss.Tokens" : rawKey(card, "AdditionalSearchTokensKey");
      const tokenText = tokenKey ? tryText(tokenKey) : null;
      if (tokenText) for (const t of tokenText.split(",")) tokens.add(t.toLowerCase());
      return {name, abbreviation: collectionInitials(name), description: collectionPlain(fixedUp), icons, keywords, subTypes, mechanics, tokens};
    }

    const cache = new Map<number, any>();
    let cacheLanguage = -1, words = null, terms = [], built = 0, buildMs = 0;
    function refreshWords() {
      lm = localization.method("get_Instance", 0).invoke(); lmGetText = lm.method("GetText", 1);
      lmTryGetText = lm.method("TryGetText", 2); gm = gameManager.method("get_Instance", 0).invoke();
      const language = enumVal(lm.method(currentLanguage.name, 0).invoke());
      if (language !== cacheLanguage) { cache.clear(); cacheLanguage = language; words = null; }
      if (!words) words = {premium: text("restrictedSearchTermPremium").toLowerCase(), unique: text("gameterm.Unique").toLowerCase(),
        isNew: text("restrictedSearchTermNew").toLowerCase(), double: text("Glossary.Double.Name").toLowerCase()};
    }
    function cardEntry(card) {
      const id = Number((card.field("ResourceId").value as any).field("Id").value);
      let entry = cache.get(id);
      if (!entry) {
        const subtypes = subtypesOf(card);
        entry = {subtypes, unique: !!card.field("Unique").value, meta: null};
        entry.meta = () => {
          if (entry.data) return entry.data;
          const t0 = Date.now();
          try { entry.data = metadata(card, id, subtypes); }
          catch (error) { log(`collection search: card ${id}: ${error}`); entry.data = {name: "", abbreviation: "", description: "",
            icons: new Set(), keywords: new Set(), subTypes: new Set(), mechanics: new Set(), tokens: new Set()}; }
          built++; buildMs += Date.now() - t0;
          return entry.data;
        };
        cache.set(id, entry);
      }
      return entry;
    }
    let failures = 0;
    changed.implementation = function (value) {
      try {
        terms = parseCollectionQuery((value as Il2Cpp.String)?.content || "");
        refreshWords();
      } catch (error) { terms = []; log(`collection search: query: ${error}`); }
      const t0 = Date.now(), before = built, beforeMs = buildMs;
      const result = changed.invokeRaw(this.handle, value);
      if (terms.length) log(`collection search: ${terms.length} term(s) filtered in ${Date.now() - t0} ms (${built - before} cards read in ${buildMs - beforeMs} ms)`);
      return result;
    };
    visible.implementation = function (cardType, card, isPremium) {
      if (!terms.length || failures > 20) return visible.invokeRaw(this.handle, cardType, card, isPremium);
      try {
        const entry = cardEntry(card as Il2Cpp.Object);
        return collectionCardMatches(terms, {subtypes: entry.subtypes, unique: entry.unique, premium: !!isPremium, meta: entry.meta,
          isNew: () => !!ownedAndNew.invoke(cardType, isPremium),
          double: () => entry.subtypes.includes(6) && listItems((card as Il2Cpp.Object).field("DoubleCardReferences").value).length > 0}, words);
      } catch (error) {
        if (++failures <= 3) log(`collection search: card filter: ${error}`);
        return visible.invokeRaw(this.handle, cardType, card, isPremium);
      }
    };
  });
