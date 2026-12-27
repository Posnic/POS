// Shared by Classic and Modern. The sale API validates the selection again.
(function (host) {
  function pickerLabels(t){
      return {
          choose_seller:t('lang_choose_seller','Choose salesperson'),
          seller_query:t('lang_seller_query','Name, code or badge'),
          move:t('lang_move','Move'),
          seller_unassign:t('lang_seller_unassign','Leave unassigned'),
          seller_me:t('lang_seller_me','Me'),
          seller_scheduled:t('lang_seller_scheduled','Scheduled'),
          seller_required:t('lang_seller_required','Seller required · Cashier stays signed in.'),
          seller_optional:t('lang_seller_optional','Cashier stays signed in.'),
          seller_short_query:t('lang_seller_short_query','Name, code or badge')
      };
  }

  // Keep the input focused for both scanners and keyboards. The shared picker
  // owns identity, permission checks, confirmation and barcode resolution.
  let sequence=0;
  function sellerSearch({picker,input,message,clear,choose,scan,t,locale,reportBadgeError}){
      let sellerText, select, number, mode, language;
      function translate(){
          language=locale || document.documentElement.lang || 'en';
          sellerText=pickerLabels(t);
          number=new Intl.NumberFormat(language);
          select=t('lang_select','Select');
          const title=sellerText.choose_seller;
          header.querySelector('strong').textContent=title;
          picker.setAttribute('aria-label',title);
          list.setAttribute('aria-label',title);
          cancel.textContent=t('lang_close','Close');
          cancel.append(' ',node('kbd','Esc'));
          cancel.setAttribute('aria-label',t('lang_close_salesperson_selector','Close salesperson selector'));
          input.setAttribute('aria-label',sellerText.seller_query);
          keys.textContent='↑ ↓ '+sellerText.move+'　Enter '+select;
          clear.textContent=sellerText.seller_unassign;
          hint.textContent=mode==='required'?sellerText.seller_required:sellerText.seller_optional;
      }
      const id='seller-options-'+(++sequence);
      const node=(tag,text='',cls='')=>{
          const el=document.createElement(tag);
          el.textContent=text;
          el.className=cls;
          return el;
      };
      picker.classList.add('seller-search');
      const header=picker.querySelector('header');
      const cancel=header.querySelector('button');
      picker.querySelector('p').remove();
      const search=node('label','','seller-query');
      search.innerHTML='<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg>';
      input.spellcheck=false;
      input.dir=document.documentElement.dir || 'ltr';
      input.setAttribute('role','combobox');
      input.setAttribute('aria-autocomplete','list');
      input.setAttribute('aria-controls',id);
      input.setAttribute('aria-expanded','false');
      search.append(input);
      const guide=node('section','','seller-guide');
      const count=node('small');
      count.setAttribute('role','status');
      count.dir='ltr';
      const keys=node('small');
      guide.append(count,keys);
      const list=node('section','','seller-options');
      list.id=id;
      list.setAttribute('role','listbox');
      const help=node('section','','seller-help');
      const hint=node('span');
      help.append(hint,clear);
      picker.append(search,guide,list,message,help);
      translate();
      const fold=s=>s.normalize('NFC').toLocaleLowerCase(language);
      let roster=[],people=[],matches=[],active=-1,current,locked=true;
      function indexRoster(){
          people=roster.map(person=>({person,name:person.name,code:person.code,
              nameKey:fold(person.name),codeKey:fold(person.code),self:person.self,scheduled:person.scheduled}));
      }
      // Keep entry fast for large rosters. Extend either edge on demand
      // without assuming a fixed row height for translated or wrapped names.
      const batch=32;
      let first=0, end=0, query='', scrolled=false;
      list.style.overflowAnchor='none';
      function render(from,to,prepend=false){
          const fragment=document.createDocumentFragment();
          for(let index=from;index<to;index++){
              const p=matches[index];
              const option=node('div');
              option.id=id+'-'+index;
              option.setAttribute('role','option');
              option.setAttribute('aria-posinset',String(index+1));
              option.setAttribute('aria-setsize',String(matches.length));
              option.setAttribute('aria-selected','false');
              const name=node('bdi',p.name);
              const start=p.nameKey.indexOf(query);
              if(query && start>=0 && p.nameKey.length===p.name.length){
                  name.replaceChildren(p.name.slice(0,start),node('mark',p.name.slice(start,start+query.length)),
                      p.name.slice(start+query.length));
              }
              if(p.self)name.append(' · '+sellerText.seller_me);
              if(p.scheduled)name.append(' · '+sellerText.seller_scheduled);
              const code=node('bdi',p.code);
              code.dir='ltr';
              option.append(name,code,node('span',select+' ↵'));
              option.onclick=()=>{ if(!locked&&picker.open)choose(p.person); };
              fragment.append(option);
          }
          if(prepend){
              const height=list.scrollHeight;
              list.prepend(fragment);
              list.scrollTop+=list.scrollHeight-height;
          }else list.append(fragment);
          first=Math.min(first,from);
          end=Math.max(end,to);
      }
      function extend(){
          if(!picker.open || !matches.length || !list.clientHeight)return;
          scrolled=list.scrollTop>0;
          if(first && list.scrollTop<list.clientHeight)
              render(Math.max(0,first-batch),first,true);
          if(end<matches.length && list.scrollHeight-list.scrollTop<2*list.clientHeight)
              render(end,Math.min(matches.length,end+batch));
      }
      list.addEventListener('scroll',extend);
      function move(index,reset=false){
          list.children[active-first]?.setAttribute('aria-selected','false');
          active=matches.length?Math.max(0,Math.min(index,matches.length-1)):-1;
          if(active<0){input.removeAttribute('aria-activedescendant');return;}
          if(active<first)render(Math.max(0,first-batch),first,true);
          if(active>=end)render(end,Math.min(matches.length,end+batch));
          const item=list.children[active-first];
          item.setAttribute('aria-selected','true');
          input.setAttribute('aria-activedescendant',item.id);
          // A scroll write after replacing rows forces synchronous layout.
          // Most keystrokes already leave the first match at the top.
          if(!reset || scrolled || active>0){
              item.scrollIntoView?.({block:'nearest'});
              scrolled=active>0;
          }
      }
      function draw(){
          if(!picker.open)return;
          input.dir=input.value?'auto':document.documentElement.dir || 'ltr';
          query=fold(input.value.trim());
          matches=locked?[]:people.filter(p=>p.nameKey.includes(query)||p.codeKey.includes(query));
          count.textContent=number.format(matches.length)+' / '+number.format(people.length);
          const exact=query?matches.findIndex(p=>p.codeKey===query):matches.findIndex(p=>p.person.id===current);
          list.replaceChildren();
          active=-1;
          first=end=Math.max(0,Math.min(exact-batch/2,matches.length-batch));
          render(first,Math.min(first+batch,matches.length));
          if(!locked&&!matches.length)list.append(node('p',t('lang_no_matches','No matches.')));
          move(exact,true);
      }
      input.oninput=draw;
      input.onkeydown=event=>{
          if(event.isComposing||!['Enter','ArrowUp','ArrowDown'].includes(event.key))return;
          event.preventDefault();
          event.stopPropagation();
          if(locked)return;
          if(event.key!=='Enter')return move(active+(event.key==='ArrowDown'?1:-1));
          if(event.repeat)return;
          const raw=input.value.trim();
          if(/^PNSELL1-/i.test(raw))return scan(raw);
          if(matches[active])choose(matches[active].person);
      };
      return {
          load(rows,assignment){
              mode=assignment;
              roster=rows;
              indexRoster();
          },
          reportBadgeError,
          set selected(person){
              current=person?.id;
              reportBadgeError?.('');
          },
          set disabled(value){
              locked=value;
              input.readOnly=value;
              list.setAttribute('aria-busy',String(value));
              draw();
          },
          open(){
              const previousLanguage=language;
              translate();
              if(language!==previousLanguage)indexRoster();
              input.placeholder=picker.clientWidth<360?sellerText.seller_short_query:
                  sellerText.seller_query;
              input.setAttribute('aria-expanded','true');
              draw();
          },
          close(){
              input.setAttribute('aria-expanded','false');
              input.removeAttribute('aria-activedescendant');
              matches=[];
              list.replaceChildren();
          }
      };
  }

  host.salespersonPicker = function (mount, client, previous, focusItems, translate, view) {
    const t = typeof translate === "function" ? translate :
      (key, text) => host.PosnicPro?.i18n?.t?.(key, text) || text;
    let generation = 0,
      pending = true,
      queuedBadge,
      mode,
      selected,
      people = [],
      invalid = false;
    const input = document.createElement("input");
    input.autocomplete = "off";
    const message = document.createElement("small");
    message.setAttribute("role", "status");
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "seller-trigger";
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M9 3h6v4H9zM8 18c0-4 8-4 8 0"/><circle cx="12" cy="12" r="2"/></svg><span aria-live="polite"><lang class="lang_seller">Seller</lang></span>';
    const caption = trigger.querySelector("span");
    if (view) caption.textContent = t("lang_seller", "Seller");
    const picker = document.createElement("dialog");
    picker.className = "seller-picker";
    picker.setAttribute("aria-label", "Salesperson");
    picker.innerHTML = '<header><strong><lang class="lang_salesperson">Salesperson</lang></strong><button type="button" aria-label="Close salesperson selector" data-t-aria-label="lang_close_salesperson_selector">×</button></header><p><lang class="lang_scan_a_badge_in_item_search_or_enter_a_cod">Scan a badge in item search or enter a code below.</lang></p>';
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "seller-clear";
    clear.hidden = true;
    clear.onclick = () => {
      selectPerson(null);
      close();
      focusItems?.();
    };
    function choose(person) {
      if (pending || !mode || !picker.open) return;
      input.value = "";
      selectPerson(person);
      close();
      focusItems?.();
    }
    // Only an explicit scan in this dialog can be cancelled by dismissing it.
    // An item-field badge remains authoritative even if checkout opens the dialog.
    let dialogScan;
    function scanInDialog(code) {
      scan(code);
      if (pending && mode) dialogScan = generation;
    }
    const control = (view || sellerSearch)({ picker, input, message, clear, choose, scan: scanInDialog, t });
    control.disabled = true;
    const close = () => {
      if (!picker.open) return;
      if (pending && dialogScan === generation) {
        generation++;
        pending = false;
        control.disabled = false;
        if (invalid) error(t("lang_choose_seller", "Choose salesperson"));
        else apply(selected);
      }
      input.value = "";
      control.close?.();
      picker.close();
    };
    picker.querySelector("button").onclick = close;
    picker.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        input.value = "";
        close();
      }
    });
    picker.onclick = (e) => {
      if (e.target !== picker) return;
      const r = picker.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
    };
    picker.oncancel = (event) => {
      event.preventDefault();
      close();
    };
    function openPicker() {
      if (!mount.isConnected || mount.hidden) return;
      if (!picker.open) picker.showModal();
      control.open();
      input.focus();
    }
    trigger.onclick = openPicker;
    mount.replaceChildren(trigger, picker);
    mount.hidden = false;
    function clearPrompt() {
      delete trigger.dataset.tTitle;
      delete trigger.dataset.enTitle;
    }
    function apply(p) {
      selected = p;
      const required = mode === "required" ? " *" : "";
      caption.textContent = p?.name || t("lang_seller", "Seller") + required;
      if (!view && !p) {
        // Translate only the role. A later locale change must never restore
        // an old caption or tooltip over an assigned name and badge.
        const role = document.createElement("lang");
        role.className = "lang_seller";
        role.textContent = "Seller";
        caption.replaceChildren(role, required);
        trigger.title = "Name, code or badge";
        trigger.dataset.tTitle = "lang_seller_query";
        host.PosnicPro?.i18n?.apply?.(trigger);
      } else {
        clearPrompt();
        trigger.title = p ? p.name + " · " + p.code : t("lang_seller_query", "Name, code or badge");
      }
      if (p) {
        const badge = document.createElement("small");
        badge.textContent = p.code;
        caption.append(badge);
      }
      clear.hidden = !p || mode === "required";
      trigger.classList.toggle("assigned", !!p);
      trigger.classList.remove("invalid");
      control.selected = p;
      invalid = false;
      message.textContent = "";
    }
    function selectPerson(p) {
      // Picking the current name must not replace a scanned badge with a code.
      if (selected?.badge && p && selected.id === p.id && !p.badge) {
        apply(selected);
        return;
      }
      if (
        selected &&
        selected.code !== p?.code &&
        !host.confirm(
          t("lang_seller_replace", "Replace {previous} with {next}?").replace(
            /\{(previous|next)\}/g,
            (_, field) => {
              const name = field === "previous" ? selected.name : p?.name || t("lang_seller_none", "Unassigned");
              return view ? "\u2068" + name + "\u2069" : name;
            },
          ),
        )
      ) {
        apply(selected);
        return;
      }
      apply(p);
    }
    function reset() {
      close();
      queuedBadge = null;
      generation++;
      input.value = "";
      pending = !mode;
      apply(mode === "self" ? people.find((p) => p.self) : null);
    }
    function error(text) {
      pending = false;
      invalid = true;
      clear.hidden = !mode || mode === "required";
      caption.textContent = t("lang_seller_check", "Check seller");
      clearPrompt();
      trigger.title = text;
      trigger.classList.remove("assigned");
      trigger.classList.add("invalid");
      message.textContent = text;
      control.selected = null;
      selected = null;
    }
    function scan(code) {
      code = String(code || "").trim();
      if (!mount.contains(trigger)) return;
      if (!code) {
        message.textContent = t("lang_choose_seller", "Choose salesperson");
        input.focus();
        return;
      }
      if (!mode) {
        if (invalid) {
          openPicker();
          return;
        }
        queuedBadge = code;
        caption.textContent = t("lang_checking", "Checking...");
        message.textContent = t("lang_checking", "Checking...");
        return;
      }
      const id = ++generation;
      pending = true;
      clear.hidden = true;
      caption.textContent = t("lang_checking", "Checking...");
      trigger.classList.remove("assigned", "invalid");
      control.disabled = true;
      input.value = "";
      message.textContent = t("lang_checking", "Checking...");
      const reject = () => {
        if (id === generation) {
          control.disabled = false;
          if (!mount.contains(trigger)) return;
          error(t("lang_seller_invalid", "Unknown or inactive seller. Choose again."));
          // A simultaneous product choice must keep its focus. The invalid
          // selection still blocks checkout until corrected through valid().
          if (!control.reportBadgeError?.(message.textContent)) openPicker();
        }
      };
      client.post(
        { url: "sales-team/resolve", data: JSON.stringify({ code }) },
        function (res) {
          if (id !== generation || !mount.contains(trigger)) return;
          const p = people.find((x) => x.id === res.data?.id);
          if (!p) return reject();
          control.disabled = false;
          pending = false;
          selectPerson({
            ...p,
            badge: res.data.via === "badge" ? code : undefined,
          });
          close();
          focusItems?.();
        },
        reject,
      );
    }
    input.autofocus = true;
    client.get(
      { url: "sales-team/lookup", data: {} },
      function (res) {
        if (!mount.contains(trigger)) return;
        if (!res.data?.people) return error(t("lang_seller_unavailable", "Sales Team unavailable. Reload the sale."));
        ({ people, mode } = res.data);
        const browsing = picker.open;
        control.load(people, mode);
        control.disabled = false;
        const earlyScan = queuedBadge;
        reset();
        if (previous) {
          const prior = people.find((p) => p.id === previous.id);
          apply(prior);
          if (previous.id && !prior)
            error(t("lang_seller_inactive", "Previous salesperson is inactive. Choose again."));
        }
        if (earlyScan) scan(earlyScan);
        else if (browsing) openPicker();
      },
      () => error(t("lang_seller_unavailable", "Sales Team unavailable. Reload the sale.")),
    );
    function valid() {
      if (
        !pending &&
        !invalid &&
        !input.value.trim() &&
        (mode !== "required" || selected)
      )
        return true;
      message.textContent = pending
        ? t("lang_checking", "Checking...")
        : t("lang_choose_a_valid_salesperson_before_payment", "Choose a valid salesperson before payment.");
      openPicker();
      return false;
    }
    return {
      reset() {
        previous = null;
        reset();
        control.disabled = !mode;
      },
      scan,
      valid,
      value: () =>
        pending || invalid || input.value.trim()
          ? "!invalid"
          : selected?.badge || selected?.code || "",
      label: () => selected?.name || t("lang_seller_none", "Unassigned"),
    };
  };
  host.salespersonPicker.search = sellerSearch;
})(window);
