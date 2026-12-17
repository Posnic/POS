/* global PosnicPro, $ */
'use strict';
$(function () {
    if (document.getElementById('ai-assist-launch')) return;
    const i18n = { t: (key, english) => PosnicPro.i18n?.t(key, english) ?? english };
    const icons={
        "expand": '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
        "restore": '<path d="M3 8h5V3m13 5h-5V3M8 21v-5H3m13 5v-5h5"/>',
        "folder": '<path d="M3 7V5a1 1 0 0 1 1-1h5l2 3h8a1 1 0 0 1 1 1v2"/><path d="M3 9h17a1 1 0 0 1 1 1l-2 8a2 2 0 0 1-2 1H5a2 2 0 0 1-2-2Z"/>',
        "camera": '<path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="4"/>',
        "search": "<circle cx=\"10.5\" cy=\"10.5\" r=\"6.5\"/><path d=\"m16 16 5 5\"/>",
        "compose": "<path d=\"M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M10 14l1-4 7-7 3 3-7 7z\"/>",
        "printer": '<path d="M7 8V3h10v5M7 17H4V9h16v8h-3"/><path d="M7 14h10v7H7zM16 11h1"/>',
        "check": '<path d="m5 12 4 4L19 6"/>',
        "history": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"3\"/><path d=\"M9 4v16\"/>",
        "close": "<path d=\"m6 6 12 12M18 6 6 18\"/>",
        "plus": "<path d=\"M12 5v14M5 12h14\"/>",
        "mic": "<rect x=\"9\" y=\"3\" width=\"6\" height=\"12\" rx=\"3\"/><path d=\"M5 11a7 7 0 0 0 14 0M12 18v3\"/>",
        "send": "<path d=\"M12 19V5m-6 6 6-6 6 6\"/>",
        "edit": "<path d=\"m4 16-1 5 5-1L20 8l-4-4Z\"/>",
        "trash": "<path d=\"M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15\"/>",
        "steer": "<path d=\"M4 5v4a4 4 0 0 0 4 4h11m-5-5 5 5-5 5\"/>",
        "spark": '<path fill="currentColor" stroke="none" d="M10 3c1.1 5.9 2.9 7.7 8 9-5.1 1.3-6.9 3.1-8 9-1.1-5.9-2.9-7.7-8-9 5.1-1.3 6.9-3.1 8-9Zm9-2c.5 2.7 1.3 3.5 4 4-2.7.5-3.5 1.3-4 4-.5-2.7-1.3-3.5-4-4 2.7-.5 3.5-1.3 4-4Z"/>'
};
    function icon(name){return '<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+icons[name]+'</svg>';}
    function feedback(id,state){
        if(!id||state==='unavailable')return;
        const box=$('<div class="assist-rating" role="group" aria-label="Rate this response" data-t-aria-label="lang_rate_this_response">').data('exchange',id).appendTo(feed);
        const thumb='<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M3 10h4v11H3zM8 10l5-8c2 0 3 2 2 5l-1 3h5a2 2 0 0 1 2 2l-2 7a2 2 0 0 1-2 2H8z"/></svg>';
        const up=$('<button type="button" aria-label="Helpful" data-t-aria-label="lang_helpful" title="Helpful" data-t-title="lang_helpful">').html(thumb).appendTo(box);
        const down=$('<button type="button" aria-label="Not helpful" data-t-aria-label="lang_not_helpful" title="Not helpful" data-t-title="lang_not_helpful">').html(thumb).appendTo(box);
        const detail=$('<div hidden><select aria-label="What went wrong" data-t-aria-label="lang_what_went_wrong"><option value="" data-t="lang_choose_a_reason_optional">Choose a reason (optional)</option><option value="incorrect" data-t="lang_wrong_answer">Wrong answer</option><option value="operation_failed" data-t="lang_operation_failed">Operation failed</option><option value="incomplete" data-t="lang_missing_a_step">Missing a step</option><option value="unclear" data-t="lang_hard_to_follow">Hard to follow</option><option value="other" data-t="lang_feedback_other">Other</option></select><input aria-label="Optional feedback" data-t-aria-label="lang_optional_feedback" maxlength="500" placeholder="What did you expect? (optional)" data-t-placeholder="lang_what_did_you_expect_optional"><button type="button"><lang class="lang_send_feedback">Send feedback</lang></button></div>').appendTo(box);
        const status=$('<small role="status">').appendTo(box);
        if(state==='helpful'||state==='not_helpful'){
            box.find('button').prop('disabled',true);
            (state==='helpful'?up:down).attr('aria-pressed','true');status.text(i18n.t('lang_feedback_saved', 'Feedback saved'));
        }
        async function save(rating){
            box.find('button').prop('disabled',true);
            try{
                const result=await request('exchanges/'+encodeURIComponent(id)+'/rating',{rating,reason:rating==='helpful'?'':detail.find('select').val(),note:rating==='helpful'?'':detail.find('input').val()});
                detail.prop('hidden',true);(result.rating==='helpful'?up:down).attr('aria-pressed','true');status.text(i18n.t('lang_feedback_saved', 'Feedback saved'));
            }catch(error){status.text(error.message);box.find('button').prop('disabled',false);}
        }
        up.on('click',()=>save('helpful'));down.on('click',()=>{detail.prop('hidden',!detail.prop('hidden'));feed.scrollTop(feed[0].scrollHeight);});
        detail.find('button').on('click',()=>save('not_helpful'));
    }
    const launcher=$('<button type="button" id="ai-assist-launch" aria-label="Open AI Assist" data-t-aria-label="lang_open_ai_assist" title="AI Assist" data-t-title="lang_ai_assist">').html(icon('spark')).appendTo('body');
    const panel=$(`<section id="ai-assist-chat" aria-label="AI Assist" data-t-aria-label="lang_ai_assist" hidden>
<header><button type="button" data-do="history" aria-label="Chat history" data-t-aria-label="lang_chat_history" title="Chat history" data-t-title="lang_chat_history" aria-expanded="false" aria-controls="assist-drawer">${icon('history')}</button><div class="assist-heading"><strong><lang class="lang_ai_assist">AI Assist</lang> <span class="assist-beta-badge"><lang class="lang_assist_beta">Beta</lang></span></strong><span class="assist-thread-title" hidden></span></div><button type="button" data-do="search" aria-label="Search recent chats" data-t-aria-label="lang_search_recent_chats" title="Search recent chats (Ctrl/⌘ K)" data-t-title="lang_search_recent_chats_ctrl_k">${icon('search')}</button><button type="button" data-do="fresh" aria-label="New chat" data-t-aria-label="lang_new_chat" title="New chat" data-t-title="lang_new_chat">${icon('compose')}</button><button type="button" data-do="capture" hidden aria-label="Save chat screenshot" title="Save chat screenshot" data-t-title="lang_save_chat_screenshot" data-t-aria-label="lang_save_chat_screenshot">${icon('camera')}</button><button type="button" data-do="expand" aria-pressed="false" aria-label="Full screen" title="Full screen" data-t-title="lang_rd_full_screen" data-t-aria-label="lang_rd_full_screen">${icon('expand')}</button><button type="button" data-do="close" aria-label="Close chat" data-t-aria-label="lang_close_chat" title="Close chat" data-t-title="lang_close_chat">${icon('close')}</button></header>
<aside id="assist-drawer" aria-label="Chat history" data-t-aria-label="lang_chat_history" hidden><strong><lang class="lang_recent_chats">Recent chats</lang></strong><label class="assist-search">${icon('search')}<input type="search" aria-label="Search recent chats" data-t-aria-label="lang_search_recent_chats" placeholder="Search recent chats" data-t-placeholder="lang_search_recent_chats" maxlength="120"></label><div class="assist-history"></div></aside>
<section class="assist-start" aria-label="Start a conversation" data-t-aria-label="lang_start_a_conversation"><h2><lang class="lang_how_can_i_help">How can I help?</lang></h2><button type="button" data-prompt="How do I get started with AI Assist?"><lang class="lang_getting_started">Getting started</lang></button><button type="button" data-prompt="How do I import items?"><lang class="lang_how_do_i_import_items">How do I import items?</lang></button><button type="button" data-prompt="How do I record a cash sale?"><lang class="lang_how_do_i_record_a_cash_sale">How do I record a cash sale?</lang></button></section>
<div class="assist-feed" role="log" aria-live="polite"></div><div class="assist-queue" aria-label="Queued messages" data-t-aria-label="lang_queued_messages" hidden></div>
<form><small class="assist-voice-status" role="status" hidden></small><textarea rows="2" aria-label="Message AI Assist" data-t-aria-label="lang_message_ai_assist" maxlength="1000" placeholder="Message AI Assist…" data-t-placeholder="lang_message_ai_assist_2"></textarea><div class="assist-file-popover" hidden></div><div class="assist-tools">
<button disabled type="button" data-do="attach" aria-label="Add a file or photo" data-t-aria-label="lang_add_a_file_or_photo">${icon('plus')}</button>
<button type="button" class="assist-picker-trigger" data-picker="access" aria-haspopup="dialog" aria-expanded="false" disabled></button>
<button type="button" class="assist-picker-trigger" data-picker="model" aria-haspopup="dialog" aria-expanded="false"></button><input type="file" hidden><button disabled type="button" data-do="mic" aria-label="Dictate" data-t-aria-label="lang_dictate">${icon('mic')}</button><button type="submit" aria-label="Send message" data-t-aria-label="lang_send_message" title="Send message" data-t-title="lang_send_message">${icon('send')}</button></div></form></section>`).appendTo('body');
    const feed = panel.find('.assist-feed'), input = panel.find('textarea').first();
    const expand=panel.find('[data-do=expand]'), captureButton=panel.find('[data-do=capture]');
    function setExpanded(full){
        const label=full?i18n.t('lang_rd_exit_full_screen','Exit full screen'):i18n.t('lang_rd_full_screen','Full screen');
        const key=full?'lang_rd_exit_full_screen':'lang_rd_full_screen';
        panel.toggleClass('assist-expanded',full);
        expand.html(icon(full?'restore':'expand')).attr({'aria-pressed':String(full),'aria-label':label,title:label,'data-t-title':key,'data-t-aria-label':key});
        captureButton.prop('hidden',!full);
    }
    expand.on('click',()=>setExpanded(!panel.hasClass('assist-expanded')));
    const grip=$('<span class="assist-resize-grip" aria-hidden="true">').attr('title',i18n.t('lang_resize_chat','Drag to resize chat')).appendTo(panel)[0];
    let drag=null;
    grip.addEventListener('pointerdown',e=>{
        if(e.button!==0||drag)return;
        const rect=panel[0].getBoundingClientRect();
        drag={id:e.pointerId,right:rect.right,bottom:rect.bottom};
        grip.setPointerCapture(e.pointerId);e.preventDefault();
    });
    grip.addEventListener('pointermove',e=>{
        if(drag?.id!==e.pointerId)return;
        panel[0].style.setProperty('--assist-width',Math.round(Math.max(320,drag.right-e.clientX))+'px');
        panel[0].style.setProperty('--assist-height',Math.round(Math.max(300,drag.bottom-e.clientY))+'px');
    });
    grip.addEventListener('lostpointercapture',()=>{drag=null;});
    captureButton.on('click',async()=>{
        captureButton.prop('disabled',true);
        try{
            await PosnicPro.lazy.load('html2canvas');
            const canvas=await window.html2canvas(panel[0],{scale:1,logging:false,onclone:(doc,copy)=>{
                copy.querySelectorAll('header button,aside,form,.assist-queue,.assist-resize-grip').forEach(el=>el.remove());
                Object.assign(copy.style,{position:'absolute',inset:'0 auto auto 0',width:panel[0].clientWidth+'px',height:'auto',maxHeight:'none',overflow:'visible'});
                const log=copy.querySelector('.assist-feed');
                Object.assign(log.style,{flex:'none',height:'auto',overflow:'visible'});
                log.scrollTop=0;
                // Canvas rendering needs an RGB fallback for theme colors mixed by CSS.
                copy.querySelectorAll('button').forEach(el=>{el.style.backgroundColor='transparent';el.style.borderColor='currentColor';});
            }});
            const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
            if(!blob)throw Error('Screenshot unavailable');
            const url=URL.createObjectURL(blob),link=document.createElement('a');
            link.href=url;link.download='ai-assist-chat.png';document.body.appendChild(link);link.click();link.remove();
            setTimeout(()=>URL.revokeObjectURL(url),60000);
        }catch(error){PosnicPro.alert('error',i18n.t('lang_chat_screenshot_failed','Could not save the chat screenshot.'));}
        finally{captureButton.prop('disabled',false);}
    });
    const voiceStatus=panel.find('.assist-voice-status'), mic=panel.find('[data-do=mic]');
    function voiceMessage(text) {voiceStatus.text(text).prop('hidden',!text);}
    const lengthStatus=$('<small role="status" hidden>').insertBefore(input);
    input.on('input',()=>{
        const length=input.val().length, over=length>1000;
        panel.find('[type=submit]').prop('disabled',over);
        lengthStatus.text(over?'Shorten this draft before sending ('+length+' / 1000).':'').prop('hidden',!over);
    });
    function cancelVoice(){
        capture?.abort();capture=null;voiceMessage('');
        mic.attr({'aria-pressed':'false','aria-label':'Dictate'});
    }
    function explainLock(selector,id,label){
        const control=panel.find('.assist-tools').find(selector);
        const wrapper=control.wrap('<span class="assist-lock">').parent().attr('data-lock',id);
        const tip=$('<span role="tooltip" hidden>').attr('id','assist-tip-'+id).appendTo(wrapper);
        function show(){
            if(!wrapper.hasClass('locked'))return;
            panel.find('.assist-lock [role=tooltip]').prop('hidden',true);
            tip.prop('hidden',false);
        }
        wrapper.on('focusin click',show).on('focusout',()=>tip.prop('hidden',true));
        wrapper.on('pointerenter',e=>{if(e.originalEvent.pointerType==='mouse')show();});
        wrapper.on('pointerleave',e=>{if(e.originalEvent.pointerType==='mouse'&&!wrapper[0].contains(document.activeElement))tip.prop('hidden',true);});
        wrapper.on('pointerdown',e=>{
            if(wrapper.hasClass('locked')&&e.originalEvent.pointerType==='touch'){
                e.preventDefault();wrapper[0].focus();show();
            }
        });
        wrapper.on('keydown',e=>{
            if(e.key==='Escape'&&!tip.prop('hidden')){e.stopPropagation();tip.prop('hidden',true);}
        });
        return message=>{
            control.prop('disabled',!!message);
            tip.text(message||'').prop('hidden',true);
            wrapper.toggleClass('locked',!!message);
            if(message)wrapper.attr({tabindex:0,role:'group','aria-label':label,'aria-describedby':tip.attr('id')});
            else wrapper.removeAttr('tabindex role aria-label aria-describedby');
        };
    }
    const lockFiles=explainLock('[data-do=attach]','files','File attachments');
    const lockMode=explainLock('[data-picker="access"]','access','Assistant permissions');
    const lockMic=explainLock('[data-do=mic]','mic','Voice input');
    $(document).on('pointerdown',e=>{
        if(!$(e.target).closest('.assist-lock.locked').length)panel.find('.assist-lock [role=tooltip]').prop('hidden',true);
    });
    let branch = PosnicPro.local.get('branch_id_set'), conversation = null, access = {}, turn = 0, capture = null, sending = false;
    let orderWatch=null;
    const fileUrls=new Set();
    let receiptContext=null, pendingCash=null;
    function stopWatch(){clearInterval(orderWatch);orderWatch=null;feed.find('[data-watch]').text(i18n.t('lang_watch_orders', 'Watch orders'));}
    const picker=$('<div class="assist-picker" role="dialog" hidden>').appendTo(panel.find('form'));
    const accessTrigger=panel.find('[data-picker=access]'),modelTrigger=panel.find('[data-picker=model]');
    let openPicker=null,modelChoice='standard';
    const modes=[
        ['read',i18n.t('lang_read_only','Read only'),i18n.t('lang_assist_read_desc','Look up records and run reports.')],
        ['ask',i18n.t('lang_ask_before_changes','Ask before changes'),i18n.t('lang_assist_ask_desc','Review changes before they are saved.')],
        ['auto',i18n.t('lang_auto_approve_routine_changes','Auto-approve routine changes'),i18n.t('lang_assist_auto_desc','Allow supported changes within your POS permissions.')]
    ];
    function modelPreferenceKey(){
        return 'assist.model.'+JSON.stringify([PosnicPro.local.get('username'),PosnicPro.local.get('branch_id_set')]);
    }
    function modelOptions(){
        return [
            ['standard',access.models?.standardLabel||'Standard',i18n.t('lang_assist_standard_desc','Included with your plan.')],
            ...(access.models?.assigned||[]).map(m=>[m.id,m.label,({bedrock:'AWS Bedrock',openai:'OpenAI',anthropic:'Anthropic'})[m.provider]]),
            ...(access.models?.shop||[]).map(m=>[m.id,m.label,'Shop provider account']),
            ...(access.models?.premium ? [['premium',access.models?.premiumLabel||'Advanced',access.models?.premium?i18n.t('lang_assist_paid_desc','Enabled for this shop.'):i18n.t('lang_assist_paid_locked','Paid upgrade through Posnic Support.')]] : [])
        ];
    }
    function effortLevels(){
        return modelChoice==='standard'?access.models?.standardEfforts||[]:(access.models?.assigned||[]).find(m=>m.id===modelChoice)?.efforts||[];
    }
    function currentEffort(){
        try{const saved=sessionStorage.getItem(modelPreferenceKey()+'.effort.'+modelChoice);return effortLevels().includes(saved)?saved:'default';}catch{return 'default';}
    }
    function modelRequest(){
        const effort=currentEffort();
        return {assist_model:modelChoice,...(effort==='default'?{}:{assist_effort:effort})};
    }
    function updatePickers(){
        const mode=modes.find(([id])=>id===(access.mode||'ask'));
        const label=access.cloud===false?i18n.t('lang_assist_knowledge_only','Knowledge only'):mode?.[1]||modes[1][1];
        accessTrigger.text(label).attr('title',label);
        const model=modelOptions().find(([id])=>id===modelChoice);
        modelTrigger.text((model?.[1]||'Standard')+(currentEffort()==='default'?'':' · '+currentEffort())).attr('title',i18n.t('lang_assist_choose_model','Choose model'));
    }
    function closePicker(restore=false){
        const trigger=openPicker==='model'?modelTrigger:accessTrigger;
        picker.prop('hidden',true).empty();openPicker=null;
        panel.find('[data-picker]').attr('aria-expanded','false');
        if(restore)trigger.trigger('focus');
    }
    function showPicker(kind){
        const toggle=openPicker===kind;closePicker();if(toggle)return;
        openPicker=kind;
        const isModel=kind==='model',trigger=isModel?modelTrigger:accessTrigger;
        trigger.attr('aria-expanded','true');
        const heading=isModel?i18n.t('lang_assist_choose_model','Choose model'):i18n.t('lang_assist_approval_mode','Approval mode');
        picker.attr('aria-label',heading).toggleClass('assist-model-picker',isModel).prop('hidden',false);
        $('<strong>').text(heading).appendTo(picker);
        if(isModel&&effortLevels().length){
            const group=$('<fieldset class="assist-effort">').appendTo(picker);
            $('<legend>').text(PosnicPro.i18n.t('lang_reasoning_effort', 'Reasoning effort')).appendTo(group);
            for(const value of ['default',...effortLevels()]){
                const button=$('<button type="button">').text(value[0].toUpperCase()+value.slice(1))
                    .attr('aria-pressed',String(currentEffort()===value)).appendTo(group);
                button.on('click',()=>{
                    try{sessionStorage.setItem(modelPreferenceKey()+'.effort.'+modelChoice,value);}catch{return;}
                    group.find('button').attr('aria-pressed','false');button.attr('aria-pressed','true');updatePickers();
                });
            }
        }
        const search=isModel?$('<input type="search">').attr({'aria-label':heading,placeholder:i18n.t('lang_assist_search_models','Search models')}).appendTo(picker):null;
        const rows=$('<div>').appendTo(picker);
        function render(){
            rows.empty();
            const needle=String(search?.val()||'').trim().toLowerCase();
            const choices=isModel?modelOptions():modes;
            for(const [id,label,description] of choices){
                if(needle&&!label.toLowerCase().includes(needle))continue;
                const locked=isModel&&id==='premium'&&!access.models?.premium;
                const selected=id===(isModel?modelChoice:access.mode);
                const row=$('<button type="button" class="assist-picker-row">').prop('disabled',locked).attr('aria-pressed',String(selected)).appendTo(rows);
                const glyph=isModel?'spark':({read:'search',ask:'check',auto:'steer'})[id];
                $('<span class="assist-choice-icon">').html(icon(glyph)).appendTo(row);
                const text=$('<span class="assist-choice-text">').appendTo(row);
                $('<b>').text(label).appendTo(text);$('<small>').text(description).appendTo(text);
                if(selected)row.append(icon('check'));
                row.on('click',()=>{
                    closePicker(true);
                    if(isModel){modelChoice=id;try{sessionStorage.setItem(modelPreferenceKey(),id);}catch{}updatePickers();}
                    else if(id!==access.mode)changeAccess(id);
                });
            }
            if(!rows.children().length)$('<small role="status">').text(i18n.t('lang_assist_no_models','No matching models')).appendTo(rows);
        }
        render();
        if(search){
            if(access.models?.canConfigure)$('<a class="assist-picker-row" href="#/settings/ai">').text('＋ Add your model').appendTo(picker).on('click',()=>{PosnicPro.openAssistModelEditor = true;
                closePicker();
                setOpen(false);
                if(location.hash==='#/settings/ai') PosnicPro.settings.openSection('ai');});
            search.on('input',render).trigger('focus');
        }else rows.find('[aria-pressed=true]').trigger('focus');
    }
    updatePickers();
    panel.on('click','[data-picker]',function(){showPicker(this.dataset.picker);});
    picker.on('keydown',e=>{
        if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closePicker(true);}
        if(!$(e.target).closest('.assist-effort').length&&['ArrowDown','ArrowUp'].includes(e.key)){
            e.preventDefault();const buttons=picker.find('.assist-picker-row:enabled'),i=buttons.index(document.activeElement);
            if(buttons.length)buttons.eq((i+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length).trigger('focus');
        }
        if(e.key==='Enter'&&e.target.type==='search'){e.preventDefault();picker.find('.assist-picker-row:enabled').first().trigger('click');}
    });
    $(document).on('pointerdown focusin',e=>{
        if(openPicker&&!$(e.target).closest('.assist-picker,[data-picker]').length)closePicker();
    });
    let changingAccess=null,scopeRevision=0;
    async function request(url, data, method) {
        if(changingAccess && url!=='access'){
            const scope=scopeRevision;
            await changingAccess;
            if(scope!==scopeRevision)throw Error('The active sign-in or outlet changed.');
        }
        return new Promise((resolve,reject) => PosnicPro.request({ url:'ask-posnic/'+url, method:method||(data?'POST':'GET'), ...(url==='ask'?{quietStatuses:[400]}:{}), ...(data?{data:JSON.stringify(data)}:{}) },
            r => r?.type==='success'?resolve(r.data):reject(Object.assign(new Error(r?.message || 'Request failed.'),{code:r?.code})),
            xhr => reject(Object.assign(new Error(xhr?.responseJSON?.message || 'AI Assist is unavailable.'),{code:xhr?.responseJSON?.code,status:xhr?.status,itemPicker:xhr?.responseJSON?.item_picker}))));
    }
    const start=panel.find('.assist-start'), title=panel.find('.assist-thread-title');
    panel.on('click','[data-prompt]',function(){input.val(this.dataset.prompt).trigger('input').trigger('focus');});
    function line(text, user=false, local=false) {
        start.prop('hidden',true);
        if(user&&!title.text())title.text(text).attr('title',text).prop('hidden',false);
        const message=$('<div>').addClass(user?'assist-user':'assist-answer').toggleClass('assist-device-only',local).text(text).appendTo(feed);
        if(!user&&!local)PosnicPro.palette?.linkPageMentions?.(message[0]);
        feed.scrollTop(feed[0].scrollHeight);
    }
    function answerLine(reply) {
        const citations=Array.isArray(reply.citations)?reply.citations:[];
        const used=new Set();
        const answer=String(reply.answer||'').replace(/[ \t]*\[(\d+)\]/g,(marker,number)=>{
            const index=Number(number)-1;
            if(!citations[index]?.title)return marker;
            used.add(index);
            return '';
        });
        line(answer);
        const titles=new Map();
        for(const [index,citation] of citations.entries()){
            if(used.size&&!used.has(index))continue;
            const title=String(citation?.title||'').trim().replace(/\s+/g,' ');
            if(title)titles.set(title.toLowerCase(),title);
        }
        if(!titles.size)return;
        const details=$('<details class="assist-references">').appendTo(feed);
        $('<summary>').text(i18n.t('lang_reference_title','Reference')+' ('+titles.size+')').appendTo(details);
        const list=$('<ul>').appendTo(details);
        for(const title of titles.values())$('<li>').text(title).appendTo(list);
    }
    function reset() {
        pendingCash=null;
        receiptContext=null;
        stopWatch();fileUrls.forEach(url=>URL.revokeObjectURL(url));fileUrls.clear();
        start.prop('hidden',false);title.empty().prop('hidden',true);
        turn++; cancelVoice(); conversation=null; sending=false; input.val('').trigger('input'); feed.empty();
        queue.length=0;queuePaused=false;editing=null;renderQueue();drawer(false);panel.find('.assist-file-popover').prop('hidden',true);panel.find('form').removeAttr('aria-busy');
    }
    let accessRevision=0, openingAccess=null;
    // Some mobile browsers resize only the visual viewport when the keyboard opens.
    function fitVisibleArea(){
        const view=window.visualViewport;
        const reduced=view && view.scale===1 && view.height>0 && view.height<window.innerHeight-1;
        panel.toggleClass('assist-reduced-viewport',Boolean(reduced));
        if(!reduced)return;
        panel[0].style.setProperty('--assist-visible-height',Math.floor(view.height)+'px');
        panel[0].style.setProperty('--assist-bottom-gap',Math.max(0,Math.ceil(window.innerHeight-view.height-view.offsetTop))+'px');
        const field=document.activeElement;
        if(field?.matches('input,textarea,select') && panel[0].contains(field)){
            const group=field.closest('.assist-cash-tender');
            const area=field.closest('.assist-feed');
            const target=group && area && group.offsetHeight<=area.clientHeight ? group : field;
            target.scrollIntoView({block:'nearest',inline:'nearest'});
        }
    }
    function setOpen(open) {
        for(const event of ['resize','scroll']){
            window.visualViewport?.[open?'addEventListener':'removeEventListener'](event,fitVisibleArea);
        }
        if(open)fitVisibleArea();
        const revision=++accessRevision;
        panel.prop('hidden',!open); launcher.attr('aria-expanded',String(open));
        if (!open) {closePicker();panel.find('.assist-file-popover').prop('hidden',true);drawer(false);stopWatch();cancelVoice();return;}
        access={};modelTrigger.prop('disabled',true);updatePickers();
        feed.children('.assist-local-file').prop('hidden',true);
        const waiting='Checking access for this outlet…';
        const unavailable='Access could not be checked. Reopen AI Assist to try again.';
        lockFiles(waiting);lockMic(waiting);lockMode(waiting);
        refreshApprovalButtons();
        openingAccess=Promise.resolve(changingAccess).catch(()=>{}).then(()=>request('access')).then(data=>{
            if(revision!==accessRevision)return;
            access=data;modelTrigger.prop('disabled',false);
            try{const saved=sessionStorage.getItem(modelPreferenceKey());modelChoice=(saved==='premium'&&data.models?.premium)||(data.models?.assigned||[]).concat(data.models?.shop||[]).some(m=>m.id===saved)||saved==='standard'?saved:data.models?.defaultModel||'standard';}
            catch{if(!data.models?.premium)modelChoice='standard';}
            updatePickers();
            feed.children('.assist-local-file').prop('hidden',!data.cloud);
            refreshApprovalButtons();
            if(!data.cloud && data.state==='unknown'){
                lockFiles(unavailable);lockMic(unavailable);lockMode(unavailable);return;
            }
            const expired=data.state==='expired';
            lockFiles(data.cloud?'':expired?'Renew Posnic Cloud to attach files and photos.':'Attach files and photos with Posnic Cloud.');
            lockMode(data.cloud?'':expired?'Renew Posnic Cloud to read shop data and make changes.':'Community includes how-to help. Reading shop data and making changes require Posnic Cloud.');
            lockMic(!data.cloud?(expired?'Renew Posnic Cloud to use voice dictation.':'Voice dictation is available in Posnic Cloud.'):data.voice?'':'Voice dictation hasn’t been configured for this Cloud shop.');
        }).catch(e=>{
            if(revision!==accessRevision)return;
            lockFiles(unavailable);lockMic(unavailable);lockMode(unavailable);line(e.message);
        });input.trigger('focus');
    }
    let featureEnabled=true;
    function clearSession(){
        scopeRevision++;
        reset();setOpen(false);access={};modelChoice='standard';updatePickers();
        resetSearch();historyRevision++;recent=[];search.val('');historyList.empty();
        $('.assist-history-settings [data-chat-rows],.assist-history-settings [data-chat-status]').empty();
        $('.assist-history-settings dialog[open]').each(function(){this.close();});
        $('#posnic_feedback_dialog').removeData('assistSubmit');
    }
    function visible(){
        const active=PosnicPro.local.get('branch_id_set');if(active!==branch){
            branch=active;clearSession();
        }
        let prefs={};try { prefs=JSON.parse(PosnicPro.local.get('general_settings')||'{}')||{}; }catch{}
        const enabled= ![false,'false',0,'0'].includes(prefs.module_ai_assist_enable);
        launcher.toggle(enabled);
        if(!enabled && featureEnabled)clearSession();
        featureEnabled=enabled;
    }
    $(document).on('click','[data-open-assist]',()=>{if(launcher.is(':visible'))setOpen(true);});
    launcher.on('click',()=>setOpen(panel.prop('hidden')));
    function drawer(open){
        panel.find('#assist-drawer').prop('hidden',!open);
        panel.find('[data-do=history]').attr('aria-expanded',String(open));
    }
    async function receiptPrint(host,receipt,revision,compact=false){
        const button=$('<button type="button" class="assist-print-action" data-pending-receipt>').appendTo(host);
        if(compact)button.addClass('assist-inline-action');
        const glyph=$('<span class="assist-print-icon">').html(icon('printer')).appendTo(button);
        const label=$('<strong>').text(compact?i18n.t('lang_print','Print'):i18n.t('lang_print_receipt','Print receipt')).appendTo(button);
        if(!compact)$('<span class="assist-print-number">').text(receipt.number).appendTo(button);
        refreshApprovalButtons();
        async function print(confirmed){
            if(!button.is('[data-pending-receipt]'))return;
            button.removeAttr('data-pending-receipt').prop('disabled',true);
            function pending(){button.attr('data-pending-receipt','');refreshApprovalButtons();}
            try{
                const data=await request('receipts/'+encodeURIComponent(receipt.id)+'/print',{confirmed});
                if(changingAccess)await changingAccess;
                if(revision!==turn)return;
                if(data.confirmationRequired||!access.cloud||access.mode==='read'||(!confirmed&&access.mode!=='auto')){pending();return;}
                if(!/^[a-f\d]{24}$/i.test(data.id))throw Error('Invalid receipt reference.');
                if(typeof PosnicPro.sales?.view?.printSale==='function')PosnicPro.sales.view.printSale(data.id,'sale');
                else location.hash='/sales/'+data.id+'/print';
                button.addClass('assist-print-requested');
                glyph.html(icon('check'));
                label.text(i18n.t('lang_print_requested','Print requested'));
            }catch(error){if(revision===turn){line(error.message);pending();}}
        }
        button.on('click',()=>print(true));
        if(receipt.auto)await print(false);
    }
    function recordLink(host,href,label){
        return $('<a class="assist-inline-action">').attr('href',href).text(label).appendTo(host);
    }
    function saleActions(id,number,host=feed,auto=false){
        if(!/^[a-f\d]{24}$/i.test(id))return;
        const actions=$('<div class="assist-record-actions">').appendTo(host);
        recordLink(actions,'#/sales/'+id,i18n.t('lang_view','View'));
        recordLink(actions,'#/sales/'+id+'/pdf',i18n.t('lang_download_pdf','Download PDF'));
        receiptPrint(actions,{id,number,auto},turn,true);
    }
    function draftLinks(host,output){
        if(!output)return;
        const actions=$('<div class="assist-record-actions">').appendTo(host);
        if(output.quotation?.id)recordLink(actions,'#/quotes/'+encodeURIComponent(output.quotation.id),i18n.t('lang_quotation_2','Quotation')+' '+(output.quotation.quote_id||''));
        for(const order of output.purchase_orders||[])recordLink(actions,'#/purchaseorders/'+encodeURIComponent(order.id),order.po_id||i18n.t('lang_purchase_orders','Purchase orders'));
    }
    const reportTables={
        top_items:{url:'sales/itemSalesReportTable',fields:{name:'Item',item_quantity:'Quantity sold',sales_count:'Sales',total_amount:'Total'}},
        category_performance:{url:'sales/categorySalesReportTable',fields:{name:'Category',item_quantity:'Quantity sold',total_amount:'Total'}},
        payment_mix:{url:'sales/paymentSalesTranscationReportTable',fields:{sales_id:'Receipt',payment_mode:'Payment method',report_amount:'Amount'}}
    };
    function csvRow(values){
        return values.map(value=>{
            let text=String(value??'');
            if(typeof value==='string'&&/^\s*[=+@-]|^[\t\r\n]/.test(text))text="'"+text;
            return '"'+text.replace(/"/g,'""')+'"';
        }).join(',')+'\r\n';
    }
    async function exportReport(report,current){
        const scope=report.scope,table=reportTables[report.intent];
        const parts=['\uFEFF'];let count=0;
        if(table){
            parts.push(csvRow(Object.values(table.fields)));
            let page=1,total;
            do{
                const data=await new Promise((resolve,reject)=>PosnicPro.get({url:table.url,data:{
                    exact_period:true,branch:scope.branch_id,starting_date:scope.from,ending_date:scope.to,page,limit:100
                }},r=>r?.type==='success'?resolve(r.data):reject(Error(r?.message||'Could not load report.')),
                xhr=>reject(Error(xhr?.responseJSON?.message||'Could not load report.'))));
                if(!current())return;
                total=Number(data.total);
                if(!Number.isFinite(total)||!Array.isArray(data.list)||(!data.list.length&&count<total))throw Error('Report changed. Please run it again.');
                for(const row of data.list)parts.push(csvRow(Object.keys(table.fields).map(k=>k==='report_amount'?row[k]??row.items_total:row[k])));
                count+=data.list.length;page++;
            }while(count<total);
        }else{
            parts.push(csvRow(['Receipt','Date (outlet time)','Currency','Item','SKU','Quantity','Unit price','Line total','Receipt total']));
            let after=null;
            do{
                const page=await request('reports/sales',{report_branch:scope.branch_id,from:scope.from,to:scope.to,tender:report.sales_export.tender,after});
                if(!current())return;
                const dates=new Intl.DateTimeFormat('sv-SE',{timeZone:page.timezone,dateStyle:'short',timeStyle:'medium'});
                for(const row of page.rows){
                    const items=row.items?.length?row.items:[{}];
                    items.forEach((item,i)=>parts.push(csvRow([row.sales_id||row._id,dates.format(new Date(row.date)),page.currency,item.name,item.sku,item.qty,item.price,item.total,i===0?row.amount:''])));
                }
                count+=page.rows.length;after=page.after;
            }while(after);
        }
        if(!count)return 0;
        saveCsv(parts,[table?report.intent:'sales',report.period||'report',scope.to.slice(0,10)].join('-'));
        return count;
    }
    function saveCsv(parts,name){
        const url=URL.createObjectURL(new Blob(parts,{type:'text/csv;charset=utf-8'}));
        const link=document.createElement('a');link.href=url;
        link.download=name.replace(/[^a-z0-9_-]/gi,'-')+'.csv';
        document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
    }
    function reportActions(report){
        if(report.backup_action==='local' && window.electronAPI){
            recordLink($('<div class="assist-record-actions">').appendTo(feed),'#/settings/backups',i18n.t('lang_desktop_backups','Backup & Recovery'));
            return;
        }
        if(report.backup_action==='support'){
            $('<button type="button" class="assist-choose-file" data-assist-support>').text(i18n.t('lang_help_feedback','Help & feedback')).appendTo(feed);
            return;
        }
        if(report.intent==='purchase_line' && report.link==='#/receivings/new'){
            recordLink($('<div class="assist-record-actions">').appendTo(feed),report.link,i18n.t('lang_new_purchase','New Purchase'));
            return;
        }
        if(report.intent==='employee_list' && report.link==='#/users'){
            recordLink($('<div class="assist-record-actions">').appendTo(feed),'#/users',i18n.t('lang_user_title','Employees'));
            return;
        }
        // Older saved totals only carry the bill count in the answer.
        const oldEmptyTotal=report.intent==='recorded_total' && report.sales_export?.empty===undefined && / across 0 bills\./.test(report.answer||'');
        if(!report.scope || oldEmptyTotal || report.sales_export?.empty || report.sales_summary?.bills===0 || report.recent_sales?.entries?.length===0)return;
        if(!report.sales_export&&!reportTables[report.intent]){
            const pages=['#/expiryreport','#/receivings','#/taxpayable','#/taxreport','#/paymentreport','#/itemreport','#/categoryreport','#/lowstockitems'];
            const page=String(report.link||'').toLowerCase();
            if(pages.includes(page))recordLink($('<div class="assist-record-actions">').appendTo(feed),page,i18n.t('lang_view_report','View report'));
            return;
        }
        const actions=$('<div class="assist-record-actions">').appendTo(feed);
        const day=report.sales_summary?.day;
        if(day && /^\d{4}-\d{2}-\d{2}$/.test(day)){
            const pdf=$('<button type="button">').text(i18n.t('lang_day_end_pdf','Day-End PDF')).appendTo(actions);
            pdf.on('click',async()=>{
                const generation=scopeRevision;
                const current=()=>generation===scopeRevision && pdf[0].isConnected && String(PosnicPro.local.get('branch_id_set'))===report.scope.branch_id;
                if(!current()){status.text(i18n.t('lang_switch_to_the_report_outlet_to_download_it','Switch to the report outlet to download it.'));return;}
                pdf.prop('disabled',true);status.text(i18n.t('lang_preparing_pdf','Preparing PDF…'));
                try{
                    const blob=await new Promise((resolve,reject)=>PosnicPro.get({url:'sales/dailyReportPdf',responseType:'blob',data:{branch:report.scope.branch_id,type:'Daily',starting_date:day,ending_date:day}},resolve,reject));
                    if(!current())return;
                    if(blob.type!=='application/pdf')throw Error();
                    PosnicPro.reportExport._download(blob,'day-end-'+day+'.pdf');
                    status.text(i18n.t('lang_pdf_downloaded','PDF downloaded.'));
                }catch(error){if(current())status.text(error?.status===403?i18n.t('lang_report_access_is_required','Report access is required.'):i18n.t('lang_day_end_pdf_failed','Could not download the Day-End PDF. Please try again.'));}
                finally{pdf.prop('disabled',false);}
            });
        }
        if(report.recent_sales?.periodList){
            recordLink(actions,'#/sales',i18n.t('lang_view_all','View All')).on('click',event=>{
                if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
                if(String(PosnicPro.local.get('branch_id_set'))!==report.scope.branch_id){event.preventDefault();return;}
                PosnicPro.sales.assistHistoryScope=report.scope;
                if(location.hash==='#/sales'){event.preventDefault();PosnicPro.sales.showDataTablePage();}
            });
        }
        const button=$('<button type="button">').text(i18n.t('lang_download_full_csv','Download full CSV')).appendTo(actions);
        const status=$('<small role="status">').appendTo(actions);
        button.on('click',async()=>{
            const generation=scopeRevision;
            const current=()=>generation===scopeRevision&&button[0].isConnected&&String(PosnicPro.local.get('branch_id_set'))===report.scope.branch_id;
            if(!current()){status.text(PosnicPro.i18n.t('lang_switch_to_the_report_outlet_to_download_it', 'Switch to the report outlet to download it.'));return;}
            button.prop('disabled',true);status.text('Preparing report…');
            try{
                const count=await exportReport(report,current);
                if(current())status.text(count?'CSV downloaded.':i18n.t('lang_no_records_to_export','No records to export'));
            }catch(error){status.text(error.message);}finally{button.prop('disabled',false);}
        });
    }
    function recentSales(report){
        if(!report.entries.length){line(report.heading);return;}
        const card=$('<section class="assist-sale-review">').appendTo(feed);
        $('<strong>').text(report.heading).appendTo(card);
        const wrap=$('<div class="assist-transactions-scroll">').appendTo(card);
        const table=$('<table>').appendTo(wrap), head=$('<tr>').appendTo($('<thead>').appendTo(table));
        for(const label of [i18n.t('lang_receipt_title','Receipt'),i18n.t('lang_date_title','Date'),...(report.periodList?[i18n.t('lang_payment_method','Payment method')]:[]),i18n.t('lang_total','Total')])$('<th scope="col">').text(label).appendTo(head);
        const body=$('<tbody>').appendTo(table);
        for(const row of report.entries){
            const tr=$('<tr>').appendTo(body),receipt=$('<td>').appendTo(tr);
            if(/^[a-f0-9]{24}$/i.test(row.id))$('<a>').attr('href','#/sales/'+row.id).text(row.receipt).appendTo(receipt);
            else receipt.text(row.receipt);
            if((report.periodList || report.single) && row.customer)$('<small>').text(row.customer).appendTo(receipt);
            $('<td>').text(row.date).appendTo(tr);
            if(report.periodList)$('<td>').text(row.payment||'—').appendTo(tr);
            $('<td>').text(row.amount).appendTo(tr);
        }
        if(report.single){
            const row=report.entries[0];
            if(row.payment)$('<small>').text(row.payment).appendTo(card);
            if(row.lines?.length){
                const lines=$('<table>').appendTo(card),labels=$('<tr>').appendTo($('<thead>').appendTo(lines));
                for(const title of [i18n.t('lang_item','Item'),i18n.t('lang_quantity_title','Qty'),i18n.t('lang_unit_price','Unit price')])$('<th scope="col">').text(title).appendTo(labels);
                const body=$('<tbody>').appendTo(lines);
                for(const item of row.lines){
                    const tr=$('<tr>').appendTo(body);
                    for(const value of [item.name,item.qty,item.price])$('<td>').text(value??'—').appendTo(tr);
                }
            }
            saleActions(row.id,row.receipt,card);
            return;
        }
        if(report.periodList)return;
        const actions=$('<div class="assist-record-actions">').appendTo(card);
        $('<button type="button">').text(i18n.t('lang_download_csv','Download CSV')).appendTo(actions).on('click',()=>{
            saveCsv(['\uFEFF',csvRow(['Receipt','Date (outlet time)','Total']),...report.entries.map(row=>csvRow([row.receipt,row.date,row.amount]))],'recent-sales-'+report.entries[0].date.slice(0,10));
        });
    }
    function salesSummary(summary){
        const card=$('<section class="assist-report-summary">').appendTo(feed);
        $('<small>').text(summary.period==='all time'?i18n.t('lang_all_time','All Time'):summary.day?(summary.period==='today'?i18n.t('lang_today_so_far','Today so far'):summary.period)+' · '+summary.day:summary.period).appendTo(card);
        if(summary.outlet)$('<span>').text(summary.outlet).appendTo(card);
        $('<div>').text(i18n.t('lang_total_sales','Total sales')).appendTo(card);
        $('<strong>').text(summary.amount).appendTo(card);
        if(summary.day){
            const metrics=$('<dl class="assist-day-metrics">').appendTo(card);
            for(const [label,value] of [[i18n.t('lang_bills','Bills'),summary.bills],[i18n.t('lang_average_bill','Average bill'),summary.average],[i18n.t('lang_highest_bill','Highest bill'),summary.highest]]){
                const cell=$('<div>').appendTo(metrics);
                $('<dt>').text(label).appendTo(cell);
                $('<dd>').text(value??'—').appendTo(cell);
            }
            return;
        }
        $('<footer>').text(i18n.t('lang_bills','Bills')+' · '+summary.bills).appendTo(card);
    }
    function receiptReview(host,result,question=true){
        const bill=result.receipt_summary;
        if(!bill?.lines?.length){$('<div class="assist-answer">').text(result.answer).appendTo(host);return;}
        const card=$('<section class="assist-sale-review">').data('bill',bill).data('version',result.revision||0).appendTo(host);
        $('<strong>').text(i18n.t('lang_sales_receipt_2','Sales Receipt')).appendTo(card);
        $('<small>').text(bill.customer).appendTo(card);
        const table=$('<table>').appendTo(card);
        const head=$('<tr>').appendTo($('<thead>').appendTo(table));
        for(const label of [i18n.t('lang_item','Item'),i18n.t('lang_quantity_title','Qty'),i18n.t('lang_unit_price','Unit price')]){
            $('<th scope="col">').text(label).appendTo(head);
        }
        const money=value=>bill.currency+' '+Number(value).toFixed(2);
        const rows=$('<tbody>').appendTo(table);
        for(const item of bill.lines){
            const row=$('<tr>').appendTo(rows);
            const name=$('<td>').text(item.item_name).appendTo(row);
            if(item.discount_amount||item.discount_percentage)$('<small>').text(item.discount_amount?
                i18n.t('lang_discount_amount','Discount amount')+' '+money(item.discount_amount):
                i18n.t('lang_discount','Discount %')+' '+item.discount_percentage+'%').appendTo(name);
            $('<td>').text(item.qty).appendTo(row);
            $('<td>').text(money(item.unit_price)).appendTo(row);
        }
        const totals=$('<div class="assist-receipt-totals">').appendTo(card);
        $('<span>').text(i18n.t('lang_tax','Tax :')).appendTo(totals);
        $('<span>').text(money(bill.tax)).appendTo(totals);
        $('<strong>').text(i18n.t('lang_total','Total')).appendTo(totals);
        $('<strong>').text(money(bill.total)).appendTo(totals);
        if(question)$('<p class="assist-payment-question">').text(i18n.t('lang_have_you_received_the_cash','Have you received the cash?')).appendTo(host);
        return card;
    }
    function viewSavedRecord(payload){
        if(['sale_editor','sale_return'].includes(payload.intent) && /^[a-f\d]{24}$/i.test(payload.receipt_context)){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            if(payload.intent==='sale_return')recordLink(actions,'#/sales/'+payload.receipt_context+'/return',i18n.t('lang_return_sale','Return Sale'));
            else recordLink(actions,'#/sales/'+payload.receipt_context+'/edit',i18n.t('lang_edit_this_bill','Edit this bill'));
        }
        if(payload.customerId && /^[a-f\d]{24}$/i.test(payload.customerId)){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            recordLink(actions,'#/customers/'+payload.customerId,i18n.t('lang_view_details','View details'));
        }
        if(payload.itemId && /^[a-f\d]{24}$/i.test(payload.itemId)){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            viewItem(payload.itemId,actions);
            recordLink(actions,'#/items/'+payload.itemId,i18n.t('lang_open_item','Open Item'));
        }
        if(!payload.taxId)return;
        const revision=turn;
        $('<button type="button"><lang class="lang_view_tax_rate">View tax rate</lang></button>').appendTo(feed).on('click',async()=>{
            try{
                const tax=await request('tax-rates/'+encodeURIComponent(payload.taxId));
                if(revision===turn)line([tax.name,tax.rate+'%',tax.branch_name].filter(Boolean).join(' · '));
            }catch(error){if(revision===turn)line(error.message);}
        });
    }
    function viewItem(itemId,host=feed){
        if(!itemId)return;
        const revision=turn;
        $('<button type="button" class="assist-inline-action"><lang class="lang_iv2_view">View item</lang></button>').appendTo(host).on('click',async()=>{
            try{
                const item=await request('catalog/'+encodeURIComponent(itemId));
                if(revision!==turn)return;
                host.prev('.assist-item-details').remove();
                const card=$('<section class="assist-item-details">').insertBefore(host);
                $('<strong>').text(item.name).appendTo(card);
                const list=$('<dl>').appendTo(card);
                for(const [label,value] of [
                    [i18n.t('lang_sku','SKU'),item.itemid],
                    [i18n.t('lang_selling_price','Selling Price'),item.selling_price],
                    [i18n.t('lang_stock','Stock'),item.available_quantity],
                    [i18n.t('lang_tax','Tax :'),item.tax!=null && String(item.tax).trim()!==''?item.tax+'%':null]
                ]){
                    if(value==null||value==='')continue;
                    $('<dt>').text(label).appendTo(list);
                    $('<dd>').text(value).appendTo(list);
                }
            }catch(error){if(revision===turn)line(error.message);}
        });
    }
    function cloudOffer(offer,question=''){
        if(offer!=='signup'&&offer!=='renew')return;
        const renew=offer==='renew',signup=window.PosnicSignupLink;
        const pdfOffer=/\bpdf\b/i.test(question)&&/\b(sales?|purchases?|quotations?|orders?)\b/i.test(question);
        const surface=pdfOffer?'ai_assist_pdf':'ai_assist';
        const url=renew?'https://www.posnic.com/account.html?utm_medium='+surface+'#subscription':signup?.signupUrl(signup.info,surface)||'https://www.posnic.com/signup.html?utm_medium='+surface;
        if(pdfOffer){
            const example=$('<details><summary>See a sample purchase order</summary></details>').appendTo(feed);
            $('<p>').text('Sample PDF · 2 × Lime Soda at ₹45 each').appendTo(example);
            $('<p>').text('Purchase order draft · Beta Drinks · ₹90 total').appendTo(example);
            $('<small>').text(i18n.t('lang_in_cloud_check_the_matched_items_supplier', 'In Cloud, check the matched items, supplier and total before saving the draft.')).appendTo(example);
        }
        $('<a class="assist-cloud-offer" target="_blank" rel="noopener noreferrer">').attr('href',url).text(renew?'Renew Cloud subscription':'Sign up for Cloud').appendTo(feed);
        if(!renew&&window.electronAPI?.desktop?.open&&PosnicPro.userACL?.branch?.write)
            $('<button type="button"><lang class="lang_connect_this_shop_to_cloud">Connect this shop to Cloud</lang></button>').appendTo(feed).on('click',async()=>{
                try{await window.electronAPI.desktop.open('cloud');}catch{line('Open Cloud Sync in Desktop Settings to connect this shop.');}
            });
    }
    const search=panel.find('.assist-search input'), historyList=panel.find('.assist-history');
    let recent=[], historyRevision=0, searchTimer, found=[], searchCursor=null, searching=false, searchError='';
    function renderRecent(){
        const query=search.val().trim().toLocaleLowerCase();
        historyList.empty();
        const displayed=new Set();
        for(const row of [...(recent||[]),...found]){
            const messages=row.messages||[],first=messages.find(m=>m.role==='user');
            if(query&&!row.id&&!messages.some(m=>String(m.payload?.question||m.payload?.answer||'').toLocaleLowerCase().includes(query)))continue;
            const id=row.id||row._id,name=row.title||first?.payload?.question||'Conversation';
            if(displayed.has(id))continue;
            displayed.add(id);
            $('<button type="button">').text(name).attr('title',name).attr('aria-current',id===conversation?'true':'false').appendTo(historyList).on('click',async()=>{
                const generation=++historyRevision,revision=turn;
                try{
                    const chat=await request('history/'+encodeURIComponent(id));
                    if(generation!==historyRevision||revision!==turn||panel.find('#assist-drawer').prop('hidden'))return;
                    reset();conversation=chat._id;
                    let question='';
                    for(const message of chat.messages){
                        if(message.role==='assistant' && message.payload.receipt_context)receiptContext=message.payload.receipt_context;
                        const payload=message.payload;
                        if(message.role==='assistant' && payload.receipt_summary){
                            const card=receiptReview(feed,payload,false);
                            if(payload.sale_number){
                                $('<div class="assist-sale-saved">').text(i18n.t('lang_cash_sale_recorded','Cash sale recorded.')+' '+payload.sale_number).appendTo(card);
                                saleActions(payload.receipt_context,payload.sale_number,card);
                            }
                        }else if(payload.recent_sales)recentSales(payload.recent_sales);
                        else if(payload.sales_summary)salesSummary(payload.sales_summary);
                        else if(message.role==='user')line(payload.question,true);
                        else answerLine(payload);
                        if(!payload.receipt_summary && payload.intent==='cash_sale_action' && payload.sale_number)saleActions(payload.receipt_context,payload.sale_number);
                        if(message.role==='user')question=message.payload.question||'';
                        else if(message.role==='assistant'){
                            reportActions(payload);
                            viewSavedRecord(message.payload);
                            refreshKitchenStatus(message.payload.kot_lookup);
                            cloudOffer(message.payload.cloud_offer,question);
                            feedback(message.payload.exchange_id,message.payload.feedback_state);
                        }
                    }
                    input.trigger('focus');
                }catch(error){if(generation===historyRevision&&revision===turn)historyList.text(error.message);}
            });
        }
        if(searching||searchError)$('<small role="status">').text(searchError||'Searching…').appendTo(historyList);
        if(searchCursor&&!searching)$('<button type="button"><lang class="lang_more_results">More results</lang></button>').appendTo(historyList).on('click',()=>searchQuestions(searchCursor));
        if(!historyList.children().length)historyList.text(query?'No matching chats.':recent?'No recent chats.':'Loading…');
    }
    let searchRevision=0;
    async function searchQuestions(before){
        const generation=++searchRevision,revision=turn,query=search.val().trim();
        if(!query)return;
        searching=true;searchError='';renderRecent();
        try{
            const page=await request('history/manage?q='+encodeURIComponent(query)+(before?'&before='+encodeURIComponent(before):''));
            if(generation!==searchRevision||revision!==turn)return;
            found=before?found.concat(page.chats):page.chats;searchCursor=page.next;
        }catch(error){if(generation===searchRevision)searchError=error.message;}
        finally{if(generation===searchRevision&&revision===turn){searching=false;renderRecent();}}
    }
    function resetSearch(){
        clearTimeout(searchTimer);searchRevision++;found=[];searchCursor=null;searching=false;searchError='';
    }
    async function openHistory(){
        const generation=++historyRevision,revision=turn;
        resetSearch();drawer(true);search.val('').trigger('focus');recent=null;historyList.text('Loading…');
        try{const rows=await request('history');if(generation!==historyRevision||revision!==turn)return;recent=rows;renderRecent();}
        catch(error){if(generation===historyRevision)historyList.text(error.message);}
    }
    search.on('input',()=>{
        resetSearch();searching=Boolean(search.val().trim());renderRecent();
        if(searching)searchTimer=setTimeout(()=>searchQuestions(null),200);
    }).on('keydown',e=>{
        if(['ArrowDown','Enter'].includes(e.key)){e.preventDefault();historyList.find('button').first().trigger(e.key==='Enter'?'click':'focus');}
    });
    historyList.on('keydown','button',function(e){
        if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();const next=e.key==='ArrowDown'?$(this).next():$(this).prev();(next.length?next:e.key==='ArrowUp'?search:$(this)).trigger('focus');}
    });
    panel.on('keydown',e=>{
        if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();openHistory();}
        if(e.key==='Escape'){e.preventDefault();if(!panel.find('#assist-drawer').prop('hidden')){drawer(false);input.trigger('focus');}else if(panel.hasClass('assist-expanded')){setExpanded(false);expand.trigger('focus');}else{setOpen(false);launcher.trigger('focus');}}
    });
    panel.on('click','[data-do]',async function(){
        const action=this.dataset.do, revision=turn;
        try {
            if(action==='fresh'){reset();input.trigger('focus');return;}
            if(action==='close'){setOpen(false);launcher.trigger('focus');return;}
            if(action==='attach'&&access.cloud)return pick();
            if(action==='mic'&&access.voice){
                if(!capture && input.val().length>1000){input.trigger('focus');return;}
                if(capture){capture.finish?.();return;}
                const desktop=!!window.electronAPI?.dictate;
                voiceMessage(desktop?'Use the microphone window to dictate.':'Waiting for microphone…');
                capture=desktop ? { result:window.electronAPI.dictate(),abort:()=>window.electronAPI.cancelDictation() }
                  : window.PosnicAssistCapture(()=>voiceMessage('Listening… Pause to finish or tap the microphone.'));
                const current=capture;
                mic.attr({'aria-pressed':'true','aria-label':desktop?'Dictation window open':'Finish dictation'});
                try {
                    const pcm=await current.result;
                    if(revision!==turn||capture!==current)return;
                    if(!pcm){voiceMessage('No speech captured.');return;}
                    voiceMessage('Transcribing…');
                    const result=await request('dictate',{pcm});
                    if(revision===turn&&capture===current){
                        const combined=[input.val(),result.text].filter(Boolean).join(' ');
                        input.val(combined).trigger('input').trigger('focus');
                        voiceMessage(combined.length>1000?'':result.text?'Review the text and press Send.':'No speech recognized.');
                    }
                }catch(error){if(revision===turn&&capture===current)voiceMessage(error.message||'Microphone unavailable. You can still type.');}
                finally{if(capture===current){capture=null;mic.attr({'aria-pressed':'false','aria-label':'Dictate'});}}
            }
            if(action==='search')return openHistory();
            if(action==='history'){
                if(panel.find('#assist-drawer').prop('hidden'))return openHistory();
                drawer(false);input.trigger('focus');
            }
        } catch(e){if(revision===turn)line(e.message);}
    });
    $(document).on('click','.assist-history-settings button',async function(){
        const button=$(this),root=button.closest('.assist-history-settings'),manager=root.find('[data-chat-manager]');
        if(!button.is('[data-manage-chats],[data-more-chats],[data-clear-chats],[data-remove-chat]'))return;
        const list=root.find('[data-chat-rows]'),status=root.find('[data-chat-status]'),more=root.find('[data-more-chats]');
        const scope=scopeRevision,outlet=PosnicPro.local.get('branch_id_set');
        if(root.data('loading'))return;
        if(button.is('[data-manage-chats]')){
            if(!manager[0].open)manager[0].showModal();
        }
        async function refresh(append){
            const page=await request('history/manage'+(append?'?before='+encodeURIComponent(more.data('cursor')):''));
            if(scope!==scopeRevision||PosnicPro.local.get('branch_id_set')!==outlet)return;
            if(!append)list.empty();
            for(const chat of page.chats){
                const row=$('<div class="assist-managed-chat">').appendTo(list);
                $('<span>').text(chat.title).attr('title',chat.title).appendTo(row);
                $('<button type="button" data-remove-chat><lang class="lang_delete">Delete</lang></button>').data('chat',chat).attr('aria-label','Delete '+chat.title).appendTo(row);
            }
            more.data('cursor',page.next).prop('hidden',!page.next);
            root.find('[data-clear-chats]').prop('hidden',!list.children().length);
            if(!list.children().length)status.text(i18n.t('lang_no_saved_chats_in_this_outlet', 'No saved chats in this outlet.'));
        }
        root.data('loading',true);status.empty();
        try{
            if(button.is('[data-manage-chats],[data-more-chats]'))return await refresh(button.is('[data-more-chats]'));
            const chat=button.data('chat'),id=chat?.id;
            if(!confirm(chat?'Delete “'+chat.title+'” from your local history?':'Clear all your local chats in this outlet?'))return;
            await request(id?'history/'+encodeURIComponent(id):'history',undefined,'DELETE');
            if(scope!==scopeRevision||PosnicPro.local.get('branch_id_set')!==outlet)return;
            if(!id||conversation===id)reset();
            drawer(false);
            const module=PosnicPro.askposnic;
            if(module&&(!id||module.conversationId===id)){
                module.conversationId=null;$('#ask_posnic_thread').empty();
            }
            $('#ask_history_list').empty();
            status.text(chat?'Chat deleted.':'Local history cleared.');
            await refresh(false);
        }catch(error){if(scope===scopeRevision)status.text(error.message);}
        finally{root.removeData('loading');}
    });
    $(document).on('click','[data-assist-support]',function(){
        const dialog=$('#posnic_feedback_dialog'),source=this;
        const currentChat=conversation,scope=scopeRevision;
        if(currentChat){
            dialog.data('assistSubmit',async function(data){
                if(scope!==scopeRevision||currentChat!==conversation)throw Error('The active chat or outlet changed. Reopen Help & feedback.');
                const chat=feed.children('.assist-answer,.assist-user').not('.assist-device-only').map(function(){return ($(this).hasClass('assist-user')?'Operator: ':'AI Assist: ')+$(this).text();}).get().join('\n');
                const transcript=!chat?'No messages in the current chat.':chat.length>80000?'[Most recent part of the displayed conversation]\n'+chat.slice(-79920):chat;
                return request('support',{email:data.email,detail:[data.category,data.name,data.comment].filter(Boolean).join('\n'),conversation_id:currentChat,exchange_id:feed.children('.assist-rating').last().data('exchange'),transcript});
            });
        }
        dialog.one('hidden.bs.modal',()=>{if(source.isConnected)source.focus();}).modal('show');
    });
    function refreshApprovalButtons(){
        const readOnly=access.mode==='read'||!access.cloud;
        feed.find('[data-pending-setting]').each(function(){
            this.disabled=Boolean(changingAccess)||readOnly||this.getAttribute('aria-busy')==='true';
            this.title=readOnly?'Choose an access mode that permits settings changes.':'';
        });
        feed.find('[data-pending-receipt]').each(function(){
            this.disabled=Boolean(changingAccess)||readOnly;
            this.title=readOnly?'Choose Ask before changes or Auto-approve to print a receipt.':'';
        });
        feed.find('[data-pending-file],[data-review-photo]').each(function(){
            const needsItem=this.hasAttribute('data-review-photo')&&!$(this).closest('.assist-photo').find('input').val().trim();
            this.disabled=Boolean(changingAccess)||readOnly||needsItem;
            this.title=readOnly?'Choose Ask before changes or Auto-approve to apply this file review.':'';
        });
        feed.find('[data-pending-change]').each(function(){
            this.disabled=Boolean(changingAccess)||readOnly||this.getAttribute('aria-busy')==='true';
            this.title=readOnly?'Choose Ask before changes or Auto-approve to apply this change.':'';
        });
    }
    async function changeAccess(mode){
        const revision=accessRevision;
        accessTrigger.prop('disabled',true);
        try{
            changingAccess=request('access',{mode},'PUT');
            refreshApprovalButtons();
            const saved=await changingAccess;
            if(revision===accessRevision)access.mode=saved.mode;
        }catch(e){if(revision===accessRevision)line(e.message);}
        finally{changingAccess=null;if(revision===accessRevision){accessTrigger.prop('disabled',!access.cloud);updatePickers();}refreshApprovalButtons();}
    }
    const fileInput=panel.find('[type=file]');
    function pick(){
        if(access.cloud)fileInput.trigger('click');
    }
    let zipLibrary;
    async function openArchive(file){
        if(!window.JSZip){
            zipLibrary ||= $.getScript('script/lazy/assist-jszip.js').catch(error=>{zipLibrary=null;throw error;});
            await zipLibrary;
        }
        return window.JSZip.loadAsync(file);
    }
    async function xmlPart(entry){
        if(!entry)throw Error('This document could not be read.');
        const xml=await new Promise((resolve,reject)=>{
            const stream=entry.internalStream('uint8array'),chunks=[];let size=0;
            stream.on('data',chunk=>{
                size+=chunk.length;
                if(size>4*1024*1024){stream.pause();reject(Error('This document is too large to preview.'));return;}
                chunks.push(chunk);
            }).on('error',reject).on('end',()=>resolve(new Blob(chunks).text())).resume();
        });
        const doc=new DOMParser().parseFromString(xml,'application/xml');
        if(doc.querySelector('parsererror'))throw Error('This document could not be read.');
        return doc;
    }
    async function documentText(file){
        const zip=await openArchive(file), doc=await xmlPart(zip.file('word/document.xml'));
        return Array.from(doc.getElementsByTagNameNS('*','p'),para=>Array.from(para.getElementsByTagNameNS('*','t'),el=>el.textContent).join('')).join('\n');
    }
    const importFields='name itemid barcode_id category_name supplier_name discount_amount discount_percentage hsncode hsndescription tax_name tax tax_type mrp_price company_price selling_price available_quantity unit sort_order'.split(' ');
    function csvSheet(source){
        // Preserve quoted newlines, doubled quotes, empty columns and text SKUs.
        let text=source.replace(/^\uFEFF/,'');
        const directive=text.match(/^sep=([,;])\r?\n/i);
        if(directive)text=text.slice(directive[0].length);
        const header=text.split(/[\r\n]/,1)[0].replace(/"(?:[^"]|"")*"/g,'');
        const delimiter=directive?.[1]||(!header.includes(',')&&header.includes(';')?';':',');
        const rows=[];let row=[],value='',quoted=false,closed=false;
        function cell(){row.push(value);value='';closed=false;}
        function end(){cell();rows.push(row);row=[];}
        for(let i=0;i<text.length;i++){
            const c=text[i];
            if(quoted){
                if(c!=='"')value+=c;
                else if(text[i+1]==='"'){value+='"';i++;}
                else{quoted=false;closed=true;}
            }else if(c===delimiter)cell();
            else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;end();}
            else if(!closed&&c==='"'&&!value)quoted=true;
            else if(closed||c==='"')throw Error('Invalid quoting in CSV row '+(rows.length+1)+'.');
            else value+=c;
            if(rows.length>501)throw Error('Use up to 500 data rows in an import.');
        }
        if(quoted)throw Error('The CSV ends inside a quoted cell.');
        if(value||closed||row.length)end();
        const width=rows[0]?.length;
        const extra=rows.findIndex(row=>row.length>width);
        if(extra!==-1)throw Error('CSV row '+(extra+1)+' has more columns than its header. Check the separator and quote values containing it.');
        return {rows,delimiter,importable:true};
    }
    async function workbookSheet(file){
        const zip=await openArchive(file),sheets=zip.file(/^xl\/worksheets\/sheet[0-9]+\.xml$/);
        const doc=await xmlPart(sheets[0]),shared=zip.file('xl/sharedStrings.xml');
        const strings=shared?Array.from((await xmlPart(shared)).getElementsByTagNameNS('*','si'),el=>el.textContent):[];
        const source=Array.from(doc.getElementsByTagNameNS('*','row'));
        const invalid=new Set(),styledNumbers=new Set(),rowNumbers=[];
        const rows=source.slice(0,501).map((row,r)=>{
            const values=[];
            const number=Number(row.getAttribute('r')||row.getElementsByTagNameNS('*','c')[0]?.getAttribute('r')?.match(/\d+$/)?.[0]||(rowNumbers.at(-1)||0)+1);
            if(!Number.isInteger(number)||number<1||number>1048576||number<=(rowNumbers.at(-1)||0))throw Error('Invalid worksheet row number.');
            rowNumbers.push(number);
            for(const cell of row.getElementsByTagNameNS('*','c')){
                const letters=/^([A-Z]{1,3})[1-9]\d*$/.exec(cell.getAttribute('r')||'');
                if(!letters)throw Error('This worksheet contains an invalid cell address.');
                let col=0;for(const char of letters[1])col=col*26+char.charCodeAt(0)-64;
                col--;
                const type=cell.getAttribute('t'),raw=cell.getElementsByTagNameNS('*','v')[0]?.textContent||'';
                const key=r+','+col;
                if(cell.getElementsByTagNameNS('*','f').length || (type&&!['s','inlineStr','str','n'].includes(type)))invalid.add(key);
                if(raw&&(!type||type==='n')&&Number(cell.getAttribute('s')))styledNumbers.add(key);
                values[col]=type==='s'?strings[Number(raw)]||'':type==='inlineStr'?cell.textContent:raw;
            }
            return values;
        });
        return {rows,rowNumbers,invalid,styledNumbers,importable:sheets.length===1&&source.length<=501};
    }
    function spreadsheetActions(card,sheet,revision){
        const {rows}=sheet,headers=(rows[0]||[]).map(value=>value.trim().toLowerCase());
        if(!sheet.importable||rows.length<2||rows.length>501){
            $('<small>').text(i18n.t('lang_for_import_use_one_worksheet_with_a_header', 'For import, use one worksheet with a header and 1 to 500 data rows.')).appendTo(card);return;
        }
        let options=0;
        function offer(fields,label){
            const columns=fields.map(field=>headers.indexOf(field));
            if(columns.some((col,i)=>col<0||headers.lastIndexOf(fields[i])!==col))return;
            options++;
            $('<button type="button">').text(label).appendTo(card).on('click',async function(){
                this.disabled=true;
                try{
                    const extracted=[fields,...rows.slice(1).map((row,i)=>columns.map((col,j)=>{
                        if(sheet.invalid?.has('0,'+col)||sheet.invalid?.has((i+1)+','+col))
                            throw Error('Paste values in the selected columns before importing row '+(sheet.rowNumbers?.[i+1]??i+2)+'.');
                        if(['itemid','barcode_id','hsncode'].includes(fields[j])&&sheet.styledNumbers?.has((i+1)+','+col))
                            throw Error('Store the identifier in row '+(sheet.rowNumbers?.[i+1]??i+2)+' as text to preserve its displayed digits.');
                        const value=row[col]??'';
                        if(sheet.delimiter===';'&&fields[j]==='selling_price'&&value.includes(',')){
                            if(!/^\d+,\d{1,2}$/.test(value.trim()))throw Error('Check the selling price in row '+(i+2)+'. Use a decimal price without thousands separators.');
                            return value.trim().replace(',','.');
                        }
                        return value;
                    }))];
                    const csv=extracted.map(row=>row.map(value=>'"'+value.replace(/"/g,'""')+'"').join(',')).join('\r\n');
                    const blob=new Blob([csv],{type:'text/csv'});
                    if(blob.size>768*1024)throw Error('Selected rows exceed 768 KB. Split the import into smaller files.');
                    const data=await readData(blob);
                    const rowNumbers=sheet.rowNumbers?.slice(1);
                    if(card[0].isConnected)await reviewFile(revision,{extension:'csv',data,
                        ...(rowNumbers?.some((n,i)=>n!==i+2)?{rowNumbers}:{})},card,this);
                }catch(error){if(revision===turn)line(error.message);this.disabled=false;}
            });
        }
        offer(['itemid','selling_price'],'Review SKU and selling price only');
        offer(importFields,'Review 18 item import columns');
        if(!options)$('<small>').text('For a price update, include itemid and selling_price. For an item import, use the Items template.').appendTo(card);
    }
    function showText(card,text){
        const lines=text.split(/\r?\n/), words=text.trim().match(/\S+/g)?.length||0;
        $('<small>').text(words+' words · '+lines.length+' lines').appendTo(card);
        const search=$('<input type="search" aria-label="Find in file" data-t-aria-label="lang_find_in_file" placeholder="Find in file" data-t-placeholder="lang_find_in_file">').appendTo(card);
        const preview=$('<pre tabindex="0">').appendTo(card);
        function display(){
            const query=search.val().trim().toLocaleLowerCase();
            const matches=query?lines.filter(line=>line.toLocaleLowerCase().includes(query)):lines;
            preview.text(matches.join('\n').slice(0,12000)||(query?'No matches.':'Empty file.'));
        }
        search.on('input',display);display();
    }
    function fileQuestion(question){
        const reference=/\b(file|document|pdf|attachment|resume|résumé|spreadsheet)\b|\bpage\s+\d+\b|\b(?:attached|uploaded)\s+(?:supplier\s+)?(?:invoice|bill|receipt|order|quotation)\b/i;
        return (/\b(inside|contain\w*|about|summary|summari[sz]e|read|say\w*|list\w*|mention\w*|extract|find|show|what|which|who|when|how much|how many)\b/i.test(question)&&reference.test(question)&&
            !/\b(how (can|do|to)|convert|create|import|upload|attach|add|save|print)\b/i.test(question))||
            /^(?:please )?(?:(?:summari[sz]e|read) (?:it|this)|what(?:'s| is) inside(?: it)?|what does it (?:say|contain))[.!? ]*$/i.test(question);
    }
    function namedDocument(question,cards){
        const extension=/\.(?:pdf|txt|md|docx|csv|xlsx|png|jpe?g|webp|json|log|xml|tsv|ya?ml)\b/i;
        if(!/\b(?:read|summari[sz]e|summary|inside|what|which|who|when|how much|how many|find|show|list|extract|compare)\b/i.test(question))return null;
        if(/\b(?:create|import|upload|attach|save|print|convert)\b/i.test(question))return null;
        const matches=[];
        let remaining=question;
        for(const card of cards){
            const name=$(card).find('.assist-file-name').text();
            if(!name)continue;
            const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
            const pattern=new RegExp('(^|[^\\p{L}\\p{N}_./-])'+escaped+'(?![\\p{L}\\p{N}_-])','iu');
            if(pattern.test(question)){matches.push(card);remaining=remaining.replace(pattern,'$1');}
        }
        if(!matches.length&&!extension.test(question))return null;
        if(!matches.length||extension.test(remaining))return {message:i18n.t('lang_attach_the_named_file_to_this_chat_so_i_ca', 'Attach the named file to this chat so I can read it on this device.')};
        if(matches.length!==1)return {message:i18n.t('lang_choose_one_attachment_to_read_if_two_files', 'Choose one attachment to read. If two files have the same name, remove one first.')};
        return {card:matches[0],question:remaining};
    }
    function fileAnswer(text,question,name,pages,firstPage=1){
        const ref=question.match(/\bpage\s+(\d+)\b/i);
        const pageNumber=ref?Number(ref[1]):null;
        if(ref && (!pages||pageNumber<firstPage||pageNumber>=firstPage+pages.length))return 'Page '+ref[1]+' is unavailable in '+name+'.';
        const lines=(pages||[text]).flatMap((part,index)=>ref&&pageNumber!==firstPage+index?[]:
            part.split(/\r?\n/).map(value=>value.trim()).filter(Boolean).map(value=>({value,page:pages?index+firstPage:null})));
        if(ref)question=question.replace(ref[0],'');
        if(ref && !lines.length)return 'Page '+pageNumber+' has no selectable text. Choose this page under Scan printed text.';
        if(!lines.length)return name+' has no readable text.';
        const ignore=new Set('what whats which who when is are was were the a an in on of from for and does do it this that me tell above attached file document pdf attachment spreadsheet resume inside about summary summarize summarise please list listed mention mentioned contain contains find show read say says'.split(' '));
        const terms=question.toLowerCase().replace(/what['’]s/g,'whats')
            .replace(/^(?:please )?(?:(?:can|could|would) you )?(?:please )?/, '')
            .replace(/\b(?:that |which )?i (?:just )?(?:attached|uploaded)\b/g,'')
            .replace(/\b(?:attached|uploaded)\s+(?:supplier\s+)?(?:invoice|bill|receipt|order|quotation)\b/g,'')
            .replace(/\bhow (?:many|much)\b/g,'').match(/[\p{L}\p{N}]+/gu)?.filter(term=>!ignore.has(term))||[];
        let selected=lines;
        if(terms.length){
            const ranked=lines.map(({value},index)=>({index,score:terms.filter(term=>value.toLowerCase().includes(term)).length}))
                .filter(row=>row.score).sort((a,b)=>b.score-a.score||a.index-b.index);
            if(!ranked.length)return 'I couldn’t find matching text in '+name+'. Ask for a summary to see its contents.';
            const indices=new Set();
            for(const {index} of ranked.slice(0,3)){indices.add(index);if(lines[index+1]?.page===lines[index].page)indices.add(index+1);}
            selected=[...indices].sort((a,b)=>a-b).map(index=>lines[index]);
        }
        const excerpt=selected.slice(0,12).map(({value,page},i)=>
            page&&page!==selected[i-1]?.page?'Page '+page+'\n'+value:value).join('\n');
        return name+'\n\n'+excerpt.slice(0,2200)+(selected.length>12||excerpt.length>2200?'…':'');
    }
    async function readData(file){
        return new Promise((resolve,reject)=>{
            const reader=new FileReader();
            reader.onload=()=>resolve(reader.result.split(',')[1]);
            reader.onerror=()=>reject(Error('File could not be read.'));
            reader.readAsDataURL(file);
        });
    }
    async function reviewFile(revision,payload,card,previewButton){
        if(!access.cloud||revision!==turn||!card[0].isConnected)return;
        const result=await request('files/preview',payload);
        if(!access.cloud||revision!==turn||!card[0].isConnected)return;
        const summary=$('<p>').text(result.answer).appendTo(card);
        if(result.review)$('<button type="button" data-pending-file>').text(result.kind==='prices'?'Approve price updates':payload.extension==='png'?'Approve photo':'Approve import').appendTo(card).on('click',async function(){
            if(this.disabled||changingAccess||!access.cloud||access.mode==='read'||revision!==turn||!card[0].isConnected)return;
            this.removeAttribute('data-pending-file');
            this.disabled=true;
            try{const applied=await request('files/'+encodeURIComponent(result.review)+'/confirm',{});if(revision===turn)line(applied.answer);}
            catch(error){
                if(revision!==turn||!card[0].isConnected)return;
                if(error.code==='stale_price_review'&&previewButton){
                    summary.text(error.message);
                    this.remove();
                    previewButton.disabled=false;
                }else{line(error.message);this.setAttribute('data-pending-file','');refreshApprovalButtons();}
            }
        });
        refreshApprovalButtons();
        feed.scrollTop(feed[0].scrollHeight);
    }
    function printedLanguage(host){
        const language=$('<select aria-label="Printed language" data-t-aria-label="lang_printed_language">').appendTo(host);
        for(const [code,name] of Object.entries({eng:'English',tam:'Tamil',hin:'Hindi',tel:'Telugu',mal:'Malayalam',kan:'Kannada',ara:'Arabic',fra:'French',spa:'Spanish'})){
            $('<option>').val(code).text(name).appendTo(language);
        }
        return language;
    }
    function documentScanner(card,file,revision,isPdf){
        const tools=$('<details class="assist-file-scanner"><summary><lang class="lang_scan_printed_text">Scan printed text</lang></summary></details>').appendTo(card);
        const page=isPdf?$('<input type="number" min="1" step="1" value="1" aria-label="Page to scan" data-t-aria-label="lang_page_to_scan">').appendTo($('<label><lang class="lang_pdf_page">PDF page </lang></label>').appendTo(tools)):null;
        const language=printedLanguage($('<label><lang class="lang_printed_language">Printed language </lang></label>').appendTo(tools));
        const scan=$('<button type="button"><lang class="lang_scan_on_this_device">Scan on this device</lang></button>').appendTo(tools);
        const status=$('<small role="status">').appendTo(tools);
        let pending;
        async function recognize(number,lang){
            scan.prop('disabled',true);status.text('Starting local scan…');
            try{
                const ocr=await import(new URL('script/lazy/assist-local-ocr.mjs',document.baseURI).href);
                const text=await ocr.recognizeFile(file,number,lang,pct=>status.text('Reading '+pct+'%'));
                if(revision!==turn||!access.cloud||!card[0].isConnected)return;
                if(!text.trim())throw Error('No text found. Check the printed language or try a clearer image.');
                const source=file.name+(isPdf?' · page '+number:'');
                const result={source,text,page:isPdf?number:null,lang};
                card.data('scanResult',result);
                status.text('Ready for questions about '+source+'.');
                return result;
            }catch(error){if(revision===turn)status.text(error.message);throw error;}
            finally{scan.prop('disabled',false);}
        }
        async function readScan(number){
            const lang=language.val();
            if(!Number.isInteger(number)||number<1)throw Error('Enter a page number starting at 1.');
            if(pending)await pending;
            if(revision!==turn||!access.cloud||!card[0].isConnected)return;
            const cached=card.data('scanResult');
            if(cached&&cached.page===(isPdf?number:null)&&cached.lang===lang)return cached;
            pending=recognize(number,lang);
            try{return await pending;}finally{pending=null;}
        }
        language.on('change',()=>card.removeData('scanResult'));
        card.data('scanPage',readScan);
        scan.on('click',async()=>{
            try{
                const result=await readScan(page?Number(page.val()):1);
                if(result)line(fileAnswer(result.text,'summarize it',result.source),false,true);
            }catch(error){if(revision===turn)status.text(error.message);}
        });
        return tools;
    }
    function approvalButton(host,label,revision,submit){
        const button=$('<button type="button" data-pending-change>').text(label).appendTo(host);
        refreshApprovalButtons();
        button.on('click',async function(){
            if(this.disabled||revision!==turn||changingAccess||!access.cloud||access.mode==='read')return;
            this.removeAttribute('data-pending-change');
            this.disabled=true;
            try{await submit(button);}
            catch(error){
                if(revision!==turn||!this.isConnected)return;
                line(error.message);
                this.setAttribute('data-pending-change','');refreshApprovalButtons();
            }
        });
    }
    function cashConfirmation(host,id,revision,onStart,onFinish){
        pendingCash?.dismiss();
        const choices=$('<div class="assist-cash-choices" role="group" aria-label="Have you received the cash?" data-t-aria-label="lang_have_you_received_the_cash">').appendTo(host);
        let busy=false;
        const prompt=choices.prev('.assist-payment-question');
        const card=prompt.prev('.assist-sale-review');
        const version=card.data('version')||0, key=id+':'+version;
        const bill=card.data('bill');
        const tools=$('<div class="assist-record-actions">').appendTo(card);
        let editor=null;
        const dismiss=()=>{editor?.remove();card.children('table,.assist-receipt-totals').prop('hidden',false);tools.remove();prompt.remove();choices.remove();if(pendingCash?.id===key)pendingCash=null;};
        function editCart(add){
            if(editor||busy||revision!==turn)return;
            editor=$('<div class="assist-cart-editor">').appendTo(card);
            const draft=bill.lines.map(row=>({id:row.item_id,name:row.item_name,qty:String(row.qty)}));
            tools.add(prompt).add(choices).prop('hidden',true);
            card.children('table,.assist-receipt-totals').prop('hidden',true);
            const rows=$('<div>').appendTo(editor);
            function draw(){
                rows.empty();
                for(const entry of draft){
                    const row=$('<div class="assist-cart-row">').appendTo(rows);
                    $('<strong class="assist-cart-item-name">').text(entry.name).appendTo(row);
                    $('<button type="button" class="assist-cart-remove">').attr({'aria-label':i18n.t('lang_remove_item','Remove Item')+' '+entry.name,title:i18n.t('lang_remove_item','Remove Item')}).html(icon('trash')).appendTo(row).on('click',()=>{draft.splice(draft.indexOf(entry),1);draw();});
                    const controls=$('<div class="assist-cart-quantity">').appendTo(row);
                    $('<span>').text(i18n.t('lang_quantity','Quantity')).appendTo(controls);
                    const stepper=$('<div class="assist-cart-stepper">').appendTo(controls);
                    const minus=$('<button type="button">').text('−').attr('aria-label',i18n.t('lang_decrease_quantity','Decrease quantity')+' '+entry.name).appendTo(stepper);
                    const qty=$('<input type="number" inputmode="decimal" min="0.001" max="100000" step="0.001" required>').val(entry.qty).attr('aria-label',i18n.t('lang_quantity_title','Qty')+' '+entry.name).appendTo(stepper);
                    const plus=$('<button type="button">').text('+').attr('aria-label',i18n.t('lang_increase_quantity','Increase quantity')+' '+entry.name).appendTo(stepper);
                    function update(){
                        entry.qty=qty.val();
                        minus.prop('disabled',!(Number(entry.qty)>1));
                        plus.prop('disabled',Number(entry.qty)>=100000);
                    }
                    function adjust(delta){
                        if(busy)return;
                        const next=Math.round(Number(entry.qty)*1000)+delta*1000;
                        if(next<1||next>100000000)return;
                        qty.val(next/1000);update();
                    }
                    minus.on('click',()=>adjust(-1));plus.on('click',()=>adjust(1));
                    qty.on('input',update).on('keydown',e=>{
                        if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();adjust(e.key==='ArrowUp'?1:-1);}
                    }).on('wheel',e=>{if(document.activeElement===qty[0])e.preventDefault();});
                    update();
                }
            }
            draw();
            const lookup=$('<div class="assist-correction">').appendTo(editor);
            const field=searchItems(lookup,'',[],revision,item=>{
                if(busy)return;
                const existing=draft.find(row=>row.id===item.id);
                if(existing)existing.qty=String(Math.round((Number(existing.qty)+1)*1000)/1000);
                else draft.push({id:item.id,name:item.name,qty:'1'});
                draw();field.val('').trigger('input').trigger('focus');
            });
            const actions=$('<div class="assist-record-actions">').appendTo(editor);
            const status=$('<small role="status">').appendTo(editor);
            const save=$('<button type="button">').text(i18n.t('lang_review_changes','Review changes')).appendTo(actions);
            $('<button type="button">').text(i18n.t('lang_cancel','Cancel')).appendTo(actions).on('click',()=>{
                editor.remove();editor=null;card.children('table,.assist-receipt-totals').add(tools).add(prompt).add(choices).prop('hidden',false);
            });
            save.on('click',async()=>{
                if(busy||revision!==turn)return;
                if(!draft.length){field.trigger('focus');return;}
                for(const el of rows.find('input').get())if(!el.reportValidity())return;
                busy=true;editor.find('input,button').prop('disabled',true);
                try{
                    const updated=await request('cash-sales/preview',{review_id:id,revision:version,lines_text:draft.map(row=>row.qty+' x '+row.id).join('\n')});
                    if(revision!==turn||!card[0].isConnected)return;
                    dismiss();const next=$('<div>').insertBefore(card);card.remove();
                    receiptReview(next,updated);cashConfirmation(next,id,revision,onStart,onFinish);
                }catch(error){status.text(error.message);editor?.find('input,button').prop('disabled',false);rows.find('input').trigger('input');busy=false;}
            });
            if(add)field.trigger('focus');else rows.find('input').first().trigger('focus').trigger('select');
        }
        if(bill?.lines?.every(row=>row.item_id)){
            $('<button type="button">').text(i18n.t('lang_edit_title','Edit')).appendTo(tools).on('click',()=>editCart(false));
            $('<button type="button">').text(i18n.t('lang_add_item','Add item')).appendTo(tools).on('click',()=>editCart(true));
        }
        const reply=async answer=>{
            if(busy||editor||revision!==turn||!choices[0].isConnected)return;
            if(answer==='cancel'){dismiss();line('Checkout cancelled.');onFinish?.(false);return;}
            if(answer==='no'){line('Waiting for cash. Choose Yes when you receive it, or Cancel.');return;}
            if(changingAccess||!access.cloud||access.mode==='read'){line('Choose write access to record this sale.');return;}
            busy=true;
            choices.find('button').prop('disabled',true);
            onStart?.();
            try{
                const saved=await request('cash-sales/'+encodeURIComponent(id)+'/confirm',{revision:version});
                if(revision!==turn)return;
                receiptContext=String(saved.sales_id||saved._id);
                dismiss();
                const destination=card.length?card:feed;
                $('<div class="assist-sale-saved" role="status">').text(i18n.t('lang_cash_sale_recorded','Cash sale recorded.')+' Receipt '+(saved.sale_number||receiptContext)+'.').appendTo(destination);
                saleActions(receiptContext,saved.sale_number||receiptContext,destination,saved.print===true && !saved.duplicate && access.mode==='auto');
                onFinish?.(true);
            }catch(error){if(revision===turn){busy=false;choices.find('button').prop('disabled',false);refreshApprovalButtons();onFinish?.(false);line(error.message);}}
        };
        const yes=i18n.t('lang_yes','Yes');
        const no=i18n.t('lang_no','No');
        const labels={
            yes:yes==='Yes'?'Yes, cash received':yes,
            no:no==='No'?'Not yet':no,
            cancel:i18n.t('lang_cancel','Cancel')
        };
        function interpret(text){
            const normalize=value=>value.normalize('NFC').trim().toLowerCase()
                .replace(/[.!।。！]+$/u,'').trim().replace(/^हाँ$/u,'हां');
            const value=normalize(text);
            if(!value)return null;
            const aliases={
                yes:['yes','cash received','yes cash received','yes, cash received',labels.yes],
                no:['no','not yet',labels.no],
                cancel:['cancel',labels.cancel]
            };
            const matches=Object.keys(aliases).filter(key=>aliases[key].some(label=>normalize(label)===value));
            return matches.length===1 ? matches[0] : null;
        }
        pendingCash={id:key,reply,dismiss,interpret};
        for(const [answer,label] of Object.entries(labels)){
            const button=$('<button type="button">').text(label).appendTo(choices);
            if(answer==='yes')button.attr({'data-pending-change':'','aria-label':'Confirm cash received'});
            button.on('click',()=>reply(answer));
        }
        refreshApprovalButtons();
    }
    function kitchenDish(result,row){
        const dish=$('<div>').appendTo(result);
        $('<span>').text(row.qty+' × '+row.item_name).appendTo(dish);
        const add=$('<button type="button" data-pending-change><lang class="lang_add_to_current_kot">Add to current KOT</lang></button>').appendTo(dish);
        refreshApprovalButtons();
        const status=$('<small role="status">').appendTo(dish);
        let attempt=0;
        add.on('click',async()=>{
            if(add.prop('disabled')||changingAccess||!access.cloud||access.mode==='read')return;
            const sales=PosnicPro.sales,table=PosnicPro.kotorder?.kotTableNumber;
            const cart=sales?.SaleTableLineItems,shop=branch,version=++attempt;
            const inCart=()=>location.hash==='#/sales/new'&&sales?.saleProcess==='KOT'&&sales.SaleAction==='add'&&
                !sales.editSaleAction&&!sales.kotPaymentMode&&!sales.paymentOnlyMode&&!PosnicPro.kotorder?.editSaleId&&table&&table===PosnicPro.kotorder?.kotTableNumber&&
                cart===sales.SaleTableLineItems&&!sales.submissionInProgress;
            if(!inCart()){status.text(i18n.t('lang_open_kot','Open KOT'));return;}
            const ready=()=>inCart()&&shop===PosnicPro.local.get('branch_id_set')&&version===attempt&&
                add[0].isConnected&&!changingAccess&&access.cloud&&access.mode!=='read'&&sales.searchItem(row.item_id)===false;
            add.attr('aria-busy','true');refreshApprovalButtons();status.text('');
            try{
                if(sales.searchItem(row.item_id)!==false)throw Error('This dish is already in the ticket. Review its quantity in KOT.');
                const fresh=await request('restaurant/cart-line',{item_id:row.item_id,qty:row.qty});
                if(fresh.lines[0]?.item_name!==row.item_name)throw Error('The menu changed. Review the document lines again.');
                const item=await new Promise((resolve,reject)=>PosnicPro.get('items/'+row.item_id,
                    r=>r?.type==='success'?resolve(r.data):reject(Error('The dish could not be loaded.')),
                    ()=>reject(Error('The dish could not be loaded.'))));
                if(!ready())throw Error('The ticket or access changed. Check the current ticket before adding this dish.');
                if(String(item.id||item.item_id)!==row.item_id)throw Error('The menu changed. Review the document lines again.');
                if(item.track_inventory===true&&item.negative_stock===false&&!(Number(item.available_quantity)>=row.qty))
                    throw Error('The reviewed quantity exceeds available stock.');
                sales.addSalesLineItems({...item,item_quantity:row.qty},ready);
            }catch(error){status.text(error.message);}
            finally{add.removeAttr('aria-busy');refreshApprovalButtons();}
        });
    }
    function localOrderRows(text,purchase){
        const source=text.split(/\r\n|\r|\n/).map(row=>row.trim()).filter(Boolean);
        const rows=source.filter(row=>/^\d+(?:\.\d{1,3})?\s*[x×]\s+\S/i.test(row));
        const lines=rows.map(row=>purchase?row:row.replace(/\s+@\s*\d+(?:\.\d+)?$/,'')).join('\n');
        return {lines,skipped:source.length-rows.length};
    }
    function documentDrafts(attachment,file,revision,localText,host=attachment){
        const isPdf=/\.pdf$/i.test(file.name);
        const hasText=typeof localText==='string';
        let run=0;
        const actions=$('<div class="assist-file-actions">').appendTo(host),editor=$('<div>').appendTo(host);
        const saleOptions=access.restaurant?[['kot','Kitchen order']]:[['cash_sale','Cash sale'],['sale_draft','Sales quotation']];
        for(const [type,label] of [...saleOptions,['purchase_order','Purchase order']]){
            $('<button type="button">').text(label).appendTo(actions).on('click',async()=>{
                const ticket=++run,purchase=type==='purchase_order';
                const current=()=>revision===turn&&ticket===run&&attachment[0].isConnected;
                editor.empty();
                const status=$('<p role="status">Reading document on this device…</p>').appendTo(editor);
                let extracted;
                try{
                    if(isPdf){
                        const reader=await import(new URL('script/lazy/assist-pdf-lines.mjs',document.baseURI).href);
                        extracted=await reader.extractLines(file,purchase);
                    }else if(hasText){
                        extracted={source:localText,lines:localOrderRows(localText,purchase).lines};
                    }
                }catch(error){if(current())status.text(i18n.t('lang_automatic_extraction_unavailable_enter_the', 'Automatic extraction unavailable. Enter the item lines below.'));}
                if(!current())return;
                if(!isPdf)status.text(i18n.t('lang_scan_the_image_below_or_enter_item_lines', 'Scan the image below or enter item lines.'));
                if(extracted)status.text(extracted.lines?'Check every suggested line against the document.':'No item lines recognized. Enter the lines from the document.');
                if(extracted?.source){
                    const source=$('<details><summary>Extracted document text</summary></details>').appendTo(editor);
                    $('<pre>').text(extracted.source).appendTo(source);
                }
                const fieldLabel=$('<label>').text(purchase?'Quantity x SKU @ unit cost':'Quantity x SKU or exact item name').appendTo(editor);
                const field=$('<textarea rows="4" maxlength="10000">').attr('placeholder',purchase?'2 x LIME-300 @ 45':'2 x LIME-300').val(extracted?.lines||'').appendTo(fieldLabel);
                $('<small>').text(purchase?'Use the supplier’s unit cost in shop currency. Orders are grouped by catalog supplier.':type==='kot'?'Match dishes to this outlet’s menu before choosing a table in KOT.':'POS uses current catalog prices and taxes for the reviewed rows.').appendTo(editor);
                const extra=$('<details><summary>Read text on this device</summary></details>').appendTo(editor);
                if(!extracted?.lines)extra.prop('open',true);
                const page=$('<input type="number" min="1" value="1" aria-label="PDF page number" data-t-aria-label="lang_pdf_page_number">').appendTo(extra).prop('hidden',!isPdf);
                const language=printedLanguage(extra);
                const scan=$('<button type="button"><lang class="lang_scan_locally">Scan locally</lang></button>').appendTo(extra);
                if(hasText){language.hide();scan.hide();}
                const report=$('<small role="status">').appendTo(extra);
                const textLabel=$('<label>').text('Text to use · keep only the item rows').appendTo(extra);
                const raw=$('<textarea rows="4" aria-label="Extracted item text" data-t-aria-label="lang_extracted_item_text">').val(extracted?.source||'').appendTo(textLabel);
                scan.on('click',async()=>{
                    scan.prop('disabled',true);report.text('Starting local OCR…');
                    try{
                        const ocr=await import(new URL('script/lazy/assist-local-ocr.mjs',document.baseURI).href);
                        const text=await ocr.recognizeFile(file,Number(page.val()),language.val(),pct=>{if(current())report.text('Reading '+pct+'%');});
                        if(current()){raw.val(text);report.text(text?'Check the quantities, SKUs and unit costs.':'No text found. Try a clearer image or enter the lines.');}
                    }catch(error){if(current())report.text(error.message||'Local scan failed.');}
                    finally{scan.prop('disabled',false);}
                });
                const useText=text=>{field.val(text).trigger('input');extra.prop('open',false);field.trigger('focus');};
                $('<button type="button"><lang class="lang_use_text_without_ai">Use text without AI</lang></button>').appendTo(extra).on('click',()=>{
                    const rows=localOrderRows(raw.val(),purchase);
                    field.val('').trigger('input');
                    if(rows.lines.length>10000){report.text(i18n.t('lang_keep_only_the_item_rows_before_continuing', 'Keep only the item rows before continuing.'));return;}
                    if(!rows.lines){
                        report.text(i18n.t('lang_no_item_rows_recognized_enter_a_quantity_a', 'No item rows recognized. Enter a quantity and item on each line, for example 2 x Tea.'));
                        return;
                    }
                    useText(rows.lines);
                    if(rows.skipped)status.text(i18n.t('lang_compare_scanned_item_rows', 'Only item rows were copied. Compare them with the scan and add any missing items before review.'));
                });
                const format=$('<button type="button"><lang class="lang_send_edited_text_to_ai">Send edited text to AI</lang></button>').appendTo(extra);
                format.on('click',async()=>{
                    const text=raw.val().trim();
                    if(!text||text.length>6000){report.text(i18n.t('lang_keep_1_to_6_000_characters_of_item_text_be', 'Keep 1 to 6,000 characters of item text before sending.'));return;}
                    format.prop('disabled',true);report.text('Formatting item lines…');
                    try{
                        const data=await request('actions/format-document-text',{...modelRequest(),type:purchase?'purchase_order':'sale_draft',text});
                        if(!current())return;
                        if(data.lines)useText(data.lines);
                        report.text(data.lines?'Review the suggested lines.':'No readable item lines found.');
                    }catch(error){if(current())report.text(error.message);}
                    finally{format.prop('disabled',false);}
                });
                const preview=$('<button type="button"><lang class="lang_review_item_lines_in_pos">Review item lines in POS</lang></button>').appendTo(editor);
                const result=$('<div>').appendTo(editor);
                field.on('input',()=>result.empty());
                preview.on('click',async()=>{
                    const lines=field.val().trim();if(!lines){field.trigger('focus');return;}
                    preview.prop('disabled',true);result.empty();field.prop('disabled',true);
                    try{
                        if(type==='kot'){
                            const order=await request('restaurant/review-lines',{lines_text:lines});
                            if(!current()||lines!==field.val().trim())return;
                            for(const row of order.lines)kitchenDish(result,row);
                            $('<p>').text('Open a new table or takeaway ticket in KOT, then add each dish here. Review modifiers and send the ticket from KOT.').appendTo(result);
                            $('<a href="#/kot"><lang class="lang_open_kot">Open KOT</lang></a>').appendTo(result);
                            return;
                        }
                        if(type==='cash_sale'){
                            const bill=await request('cash-sales/preview',{lines_text:lines});
                            if(!current()||lines!==field.val().trim())return;
                            receiptReview(result,bill);
                            const lock=value=>{preview.add(field).add(actions.find('button')).prop('disabled',value);extra.prop('hidden',value);};
                            cashConfirmation(result,bill.cash_review,revision,()=>lock(true),saved=>{
                                if(saved){actions.find('button').prop('disabled',false);}else lock(false);
                            });
                            return;
                        }
                        const draft=await request('actions/draft',{type,payload:{source:isPdf?'pdf':'document',lines_text:lines}});
                        if(!current())return;
                        const payload=draft.payload;
                        if(purchase){
                            for(const order of payload.orders){
                                $('<strong>').text(order.supplier_name).appendTo(result);
                                for(const row of order.items)$('<div>').text(row.qty_ordered+' × '+row.item_name+' @ '+row.unit_cost).appendTo(result);
                                $('<div>').text('Order total: '+(order.items.reduce((sum,row)=>sum+Math.round(row.qty_ordered*row.unit_cost*100),0)/100)).appendTo(result);
                            }
                        }else{
                            for(const row of payload.lines)$('<div>').text(row.qty+' × '+row.item_name+' @ '+row.unit_price).appendTo(result);
                            $('<strong>').text('Total: '+payload.total).appendTo(result);
                        }
                        approvalButton(result,purchase?'Save purchase order draft':'Save sales quotation',revision,async()=>{
                            preview.prop('disabled',true);field.prop('disabled',true);actions.find('button').prop('disabled',true);
                            try{
                                extra.prop('hidden',true);const saved=await request('actions/confirm',{token:draft.token});if(!current())return;
                                result.empty().text(purchase?'Purchase order draft saved. Open Purchase Orders to review and receive it.':'Quotation saved. Open Quotations to continue to checkout.');
                                draftLinks(result,saved.output);
                            }catch(error){if(current()){result.empty().text(error.message);preview.prop('disabled',false);field.prop('disabled',false);actions.find('button').prop('disabled',false);}}
                        });
                    }catch(error){if(current())result.text(error.message);}
                    finally{if(current()){preview.prop('disabled',false);field.prop('disabled',false);}}
                });
                feed.scrollTop(feed[0].scrollHeight);
            });
        }
    }
    fileInput.on('change',async function(){
        const file=this.files[0], revision=turn;this.value='';
        if(!file||!access.cloud)return;
        try{
            const extension=file.name.split('.').pop().toLowerCase();
            start.prop('hidden',true);
            const attachment=$('<div class="assist-local-file">').appendTo(feed);
            const header=$('<div class="assist-file-header">').appendTo(attachment);
            const mark=$('<span class="assist-file-mark">').html(icon('folder')).appendTo(header);
            const info=$('<div class="assist-file-info">').appendTo(header);
            $('<strong class="assist-file-name">').text(file.name).appendTo(info);
            $('<small>').text('On this device · '+Math.ceil(file.size/1024)+' KB').appendTo(info);
            $('<button type="button" aria-label="Remove attachment" data-t-aria-label="lang_remove_attachment"></button>').html(icon('close')).appendTo(header).on('click',()=>{attachment.remove();if(!feed.children().length)start.prop('hidden',false);});
            feed.scrollTop(feed[0].scrollHeight);
            if(['jpg','jpeg','png'].includes(extension)){
                if(file.size>5*1024*1024)throw Error('Choose a photo under 5 MB.');
                attachment.data('readContents',()=>'');
                const bitmap=await createImageBitmap(file);
                const scale=Math.min(1,800/Math.max(bitmap.width,bitmap.height));
                const canvas=document.createElement('canvas');
                canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
                canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
                if(revision!==turn||!attachment[0].isConnected)return;
                const png=canvas.toDataURL('image/png');
                mark.replaceWith($('<img class="assist-file-thumbnail" alt="">').attr('src',png));
                documentScanner(attachment,file,revision,false);
                const photo=$('<details><summary><lang class="lang_use_as_item_photo">Use as item photo</lang></summary></details>').appendTo(attachment);
                const card=$('<div class="assist-photo"><label><lang class="lang_item_name_or_sku">Item name or SKU</lang><input maxlength="200"></label><button type="button" data-review-photo><lang class="lang_send_photo_to_pos_for_review">Send photo to POS for review</lang></button></div>').appendTo(photo);
                card.find('input').on('input',refreshApprovalButtons);
                card.find('button').on('click',async function(){
                    if(this.disabled||changingAccess||!access.cloud||access.mode==='read')return;
                    this.removeAttribute('data-review-photo');
                    this.disabled=true;
                    try{await reviewFile(revision,{extension:'png',data:png.split(',')[1],target:card.find('input').val()},card);}
                    catch(error){if(revision===turn&&card[0].isConnected){line(error.message);this.setAttribute('data-review-photo','');refreshApprovalButtons();}}
                });
                refreshApprovalButtons();
                const drafts=$('<details><summary><lang class="lang_create_a_transaction">Create a transaction</lang></summary></details>').appendTo(attachment);
                documentDrafts(attachment,file,revision,undefined,drafts);
                feed.scrollTop(feed[0].scrollHeight);return;
            }
            if(extension==='pdf'){
                documentScanner(attachment,file,revision,true);
                let extracted;
                attachment.data('readContents',async()=>{
                    if(!extracted){
                        const reader=await import(new URL('script/lazy/assist-pdf-lines.mjs',document.baseURI).href);
                        extracted=await reader.extractLines(file,false);
                        attachment.data('textPages',extracted.pages);
                    }
                    return extracted.source;
                });
                const url=URL.createObjectURL(new Blob([file],{type:'application/pdf'}));fileUrls.add(url);
                $('<button type="button"><lang class="lang_read_contents">Read contents</lang></button>').appendTo(attachment).on('click',()=>{
                    attachment.removeData('scanResult');
                    queue.push({text:'Summarize this PDF',attachment:attachment[0]});renderQueue();drain();
                });
                $('<a target="_blank" rel="noopener noreferrer"><lang class="lang_view_pdf_on_this_device">View PDF on this device</lang></a>').attr('href',url).appendTo(attachment);
                attachment.find('[aria-label="Remove attachment"]').on('click',()=>{URL.revokeObjectURL(url);fileUrls.delete(url);});
                documentDrafts(attachment,file,revision);
                return;
            }
            if(extension==='docx'||extension==='xlsx'||extension==='csv'||['txt','md','json','log','xml','tsv','yaml','yml'].includes(extension)||file.type.startsWith('text/')){
                if(file.size>4*1024*1024)throw Error('Local text previews support files up to 4 MB.');
                const sheet=extension==='xlsx'?await workbookSheet(file):null;
                const reading=extension==='docx'?documentText(file):sheet?Promise.resolve(sheet.rows.map(row=>row.join('\t')).join('\n')):file.text();
                attachment.data('readContents',()=>reading);
                const text=await reading;
                if(revision!==turn)return;
                if(extension==='xlsx')$('<small>').text('Worksheet preview · up to 501 rows').appendTo(attachment);
                showText(attachment,text);
                attachment.data('readContents',()=>text);
                if(['txt','md','docx'].includes(extension))documentDrafts(attachment,file,revision,text);
                if(sheet)spreadsheetActions(attachment,sheet,revision);
                if(extension==='csv')spreadsheetActions(attachment,csvSheet(text),revision);
            }else{
                $('<p>').text(i18n.t('lang_preview_is_unavailable_for_this_file_type', 'Preview is unavailable for this file type.')).appendTo(attachment);return;
            }
            feed.scrollTop(feed[0].scrollHeight);
        }catch(error){if(revision===turn)line(error.message);}
    });
    input.on('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.originalEvent?.isComposing){e.preventDefault();panel.find('form').trigger('submit');}});
    const queue=[];
    let editing=null;
    let queuePaused=false;
    function renderQueue(){
        if(!queue.length)queuePaused=false;
        const list=panel.find('.assist-queue').empty().prop('hidden',!queue.length);
        for(const entry of queue){
            const row=$('<div class="assist-queued-row">').appendTo(list);
            if(editing?.entry===entry){
                const field=$('<input type="text" maxlength="1000" aria-label="Edit queued message" data-t-aria-label="lang_edit_queued_message">').val(editing.draft).appendTo(row);
                field.on('input',()=>{editing.draft=field.val();});
                const save=()=>{
                    if(!field.val().trim())return;
                    entry.text=field.val().trim();editing=null;renderQueue();drain();
                };
                $('<button type="button"><lang class="lang_save_title">Save</lang></button>').appendTo(row).on('click',save);
                field.on('keydown',e=>{if(e.originalEvent?.isComposing)return;if(e.key==='Enter'){e.preventDefault();save();}if(e.key==='Escape'){e.stopPropagation();editing=null;renderQueue();drain();}}).trigger('focus');
                continue;
            }
            $('<span class="assist-queued-text">').text(entry.text).attr('title',entry.text).appendTo(row);
            function button(name,label,click){
                $('<button type="button">').html(icon(name)).attr({'aria-label':label,title:label}).appendTo(row).on('click',click);
            }
            button('steer','Steer · send next',()=>{
                queue.splice(queue.indexOf(entry),1);queue.unshift(entry);renderQueue();drain();
            });
            button('edit','Edit queued message',()=>{editing={entry,draft:entry.text};renderQueue();});
            button('trash','Delete queued message',()=>{queue.splice(queue.indexOf(entry),1);renderQueue();drain();});
        }
        if(queuePaused){
            $('<button type="button"><lang class="lang_resume_queue">Resume queue</lang></button>').prop('disabled',!!editing).appendTo(list).on('click',()=>{
                queuePaused=false;renderQueue();drain();
            });
        }
    }
    function itemPicker(host,picker,revision){
        searchItems(host,picker.query,picker.choices,revision,item=>{
            const lines=picker.lines.slice();
            lines[picker.line]=picker.quantity+' x '+item.id;
            const suffix=picker.quoted!=null?' at INR '+picker.quoted+' each':'';
            host.remove();
            queue.unshift({text:'Sell '+lines.join('\n')+suffix+' for cash',label:picker.quantity+' × '+item.name});
            queuePaused=false;renderQueue();drain();
        }).trigger('focus').trigger('select');
    }
    function searchItems(host,initial,choices,revision,onChoose){
        const label=$('<label class="assist-item-search">').appendTo(host);
        label.append(icon('search'));
        const search=$('<input type="search" aria-label="Search outlet items" data-t-aria-label="lang_search_outlet_items" placeholder="Search by item name or code" data-t-placeholder="lang_search_by_item_name_or_code">').appendTo(label);
        const list=$('<div class="assist-item-options" aria-live="polite">').appendTo(host);
        let serial=0,timer;
        function show(choices){
            list.empty();
            if(!choices.length)list.text(PosnicPro.i18n.t('lang_no_matching_items_try_another_name_or_code', 'No matching items. Try another name or code.'));
            choices.forEach(item=>{
                const option=$('<button type="button" class="assist-inline-action">').appendTo(list);
                $('<strong>').text(item.name).appendTo(option);
                if(item.code)$('<small>').text(item.code).appendTo(option);
                option.on('click',()=>{
                    if(revision!==turn)return;
                    onChoose(item);
                });
            });
        }
        search.val(initial).on('input',()=>{
            clearTimeout(timer);const current=++serial,query=search.val().trim();
            list.empty();if(!query)return;
            timer=setTimeout(async()=>{
                try{const result=await request('cash-sales/search',{query});if(current===serial&&revision===turn&&host[0].isConnected)show(result.choices);}
                catch(error){if(current===serial)list.text(error.message);}
            },180);
        }).on('keydown',event=>{if(event.key==='Enter')event.preventDefault();});
        if(initial)show(choices);
        return search;
    }
    function drain(){
        if(sending||editing||queuePaused||!queue.length)return;
        const next=queue.shift();renderQueue();send(next.text,next.attachment,next.cards,next.cashReview,next.label);
    }
    function refreshKitchenStatus(lookup){
        if(!access.cloud||!lookup)return;
        const prompts={floor:'Which tables have open KOTs?',oldest:'Which table has waited longest?',takeaway:'Show takeaway'};
        const table=lookup.kind==='table' && typeof lookup.table==='string' && /^[\p{L}\p{M}\p{N}_ -]{1,120}$/u.test(lookup.table);
        const question=table?'Show table '+lookup.table:Object.hasOwn(prompts,lookup.kind)?prompts[lookup.kind]:null;
        if(!question)return;
        $('<button type="button"><lang class="lang_refresh_kitchen_status">Refresh kitchen status</lang></button>').appendTo(feed).on('click',()=>{
            queue.push({text:question});renderQueue();drain();
        });
    }
    panel.find('form').on('submit',e=>{
        e.preventDefault();const text=input.val().trim();if(!text||capture||input.val().length>1000)return;
        voiceMessage('');
        const cards=feed.children('.assist-local-file').toArray();
        input.val('').trigger('input');queue.push({text,attachment:cards.at(-1),cards,cashReview:pendingCash?.id});renderQueue();drain();
    });
    async function send(question,attachment,cards=[],cashReview,label){
        const named=namedDocument(question,cards);
        if(named?.card)attachment=named.card;
        const local=named||fileQuestion(question)&&(attachment||/\b(above|attached|uploaded|this|that)\b|\bpage\s+\d+\b|\b(?:the|my) (?:pdf|file|document|spreadsheet)\b/i.test(question));
        const revision=turn;sending=true;line(label||question,true,!!local);
        const pending=$('<span class="assist-pending" role="status" aria-label="AI Assist is responding" data-t-aria-label="lang_ai_assist_is_responding"><i></i><i></i><i></i></span>').appendTo(feed);
        feed.scrollTop(feed[0].scrollHeight);
        panel.find('form').attr('aria-busy','true');
        try{
            await openingAccess;
            if(revision!==turn)return;
            const answer=!local && pendingCash?.interpret(question);
            if(answer){
                if(pendingCash.id!==cashReview){line('Review the cash total above and reply again.');return;}
                await pendingCash.reply(answer);return;
            }
            if(!local && pendingCash)pendingCash.dismiss();
            if(local){
                if(!access.cloud){
                    const offer=access.state==='expired'?'renew':access.state==='community'?'signup':null;
                    line(offer==='renew'?'Renew Posnic Cloud to read attachments on this device.':offer?'Reading attachments on this device is available with Posnic Cloud.':'Reopen AI Assist to check file access for this outlet.',false,true);
                    cloudOffer(offer);return;
                }
                if(named?.message){line(named.message,false,true);return;}
                if(!attachment?.isConnected){line('Attach the document to this chat so I can read it.',false,true);return;}
                const card=$(attachment),read=card.data('readContents');
                if(!read){line('This attachment has no readable text preview yet.',false,true);return;}
                try{
                    const requested=question.match(/\bpage\s+(\d+)\b/i);
                    const scan=card.data('scanResult');
                    let scanned=scan&&(!requested||Number(requested[1])===scan.page)?scan:null;
                    let content=scanned?scanned.text:await read();
                    const pages=card.data('textPages'),number=requested?Number(requested[1]):1;
                    const emptyPage=requested&&pages&&number>=1&&number<=pages.length&&!pages[number-1].trim();
                    if(!scanned&&card.data('scanPage')&&(emptyPage||(!content.trim()&&(!requested||pages&&number>=1&&number<=pages.length)))){
                        card.children('.assist-file-scanner').prop('open',true);
                        scanned=await card.data('scanPage')(number);
                        if(!scanned)return;
                        content=scanned.text;
                    }
                    if(revision!==turn||!access.cloud)return;
                    if(!attachment.isConnected){line('The attachment was removed.',false,true);return;}
                    const name=scanned?scanned.source:card.find('.assist-file-name').text();
                    line(fileAnswer(content,named?.question||question,name,scanned?(scanned.page?[content]:undefined):card.data('textPages'),scanned?.page||1),false,true);
                    if(!content.trim())card.children('.assist-file-scanner').prop('open',true);
                }catch(error){if(revision===turn)line('I couldn’t read this attachment. '+error.message,false,true);}
                return;
            }
            const client={surface:window.electronAPI?'desktop':'web',locale:navigator.language,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone};
            if(client.surface==='desktop' && /\bback[ -]?ups?\b/i.test(question)){
                try{client.local_backup=(await window.electronAPI.desktop.capabilities()).backup===true;}catch{ /* Older desktop shells may lack capabilities. */ }
            }
            const r=await request('ask',{question,conversation_id:conversation,client,receipt_context:receiptContext,...modelRequest()});if(revision!==turn)return;conversation=r.conversation_id;
            if(r.cash_review)receiptReview(feed,r);else if(r.recent_sales)recentSales(r.recent_sales);else if(r.sales_summary)salesSummary(r.sales_summary);else answerLine(r);
            receiptContext=r.receipt_print?.id||r.receipt_context||receiptContext;
            if(r.cash_review)cashConfirmation(feed,r.cash_review,revision);
            reportActions(r);
            if(r.kitchen_review){
                approvalButton(feed,'Send KOT',revision,async button=>{
                    const ticket=await request('restaurant/tickets/'+encodeURIComponent(r.kitchen_review)+'/confirm',{});
                    if(revision===turn){
                        button.remove();line('Kitchen ticket '+ticket.sales_id+' recorded.');
                        $('<a href="#/kot"><lang class="lang_view_kitchen_tickets">View kitchen tickets</lang></a>').appendTo(feed);
                    }
                });
            }
            if(r.receipt_print)await receiptPrint(feed,r.receipt_print,revision);
            cloudOffer(r.cloud_offer,question);
            refreshKitchenStatus(r.kot_lookup);
            if(r.suggestions?.length){
                const choices=$('<div class="assist-record-actions">').appendTo(feed);
                for(const prompt of r.suggestions.slice(0,3)){
                    if(typeof prompt!=='string')continue;
                    $('<button type="button">').text(prompt).appendTo(choices).on('click',()=>{
                        if(revision!==turn||conversation!==r.conversation_id)return;
                        input.val(prompt).trigger('input').trigger('focus');
                    });
                }
            }
            if(r.discount_choices){
                const choices=$('<div class="assist-record-actions">').appendTo(feed);
                for(const label of ['This sale only','Reusable coupon','Item defaults']){
                    $('<button type="button">').text(label).appendTo(choices).on('click',()=>{
                        if(revision!==turn||conversation!==r.conversation_id)return;
                        choices.remove();const scope={'This sale only':'this sale','Reusable coupon':'a coupon','Item defaults':'all catalog items'}[label];input.val('Apply '+r.discount_rate+'% discount to '+scope);panel.find('form').trigger('submit');
                    });
                }
            }
            if(r.restaurant_enable){
                approvalButton(feed,'Enable Restaurant',revision,async button=>{
                    const saved=await request('restaurant/enable',{review_outlet:r.restaurant_enable,conversation_id:r.conversation_id});
                    if(revision!==turn || String(PosnicPro.local.get('branch_id_set'))!==r.restaurant_enable)return;
                    button.remove();
                    const general=PosnicPro.features?._blob?.();
                    if(general){general.table_options=true;PosnicPro.local.set('general_settings',JSON.stringify(general));}
                    PosnicPro.local.set('table_options','enable');
                    $('#table_options').prop('checked',true);
                    PosnicPro.applyKotVisibility(true);
                    PosnicPro.settings?.applyModuleNav?.();
                    line(saved.answer);
                    recordLink(feed,'#/settings/tableorder',i18n.t('lang_restaurant','Restaurant'));
                    recordLink(feed,'#/kot',i18n.t('lang_kot_title','KOT - Kitchen Order'));
                });
            }
            const pages={'settings/modules':'Features','settings/tableorder':'Restaurant','settings/marketingmodule':'Marketing',kot:'KOT',items:'Items',onlineorders:'Online orders',customers:'Customers',quotes:'Quotations','sales/new':'New sale',sales:'Sales history',purchaseorders:'Purchase orders',suppliers:'Suppliers',inventorycounts:'Inventory counts','settings/taxmodule':'Tax settings'};
            if(r.page && Object.hasOwn(pages,r.page)){
                const label=pages[r.page];
                const table=r.page==='kot' && typeof r.kot_table==='string' && /^[\p{L}\p{M}\p{N}_ -]{1,120}$/u.test(r.kot_table) ? r.kot_table : '';
                const destination=table ? '#/kot/'+encodeURIComponent(table) : '#/'+r.page;
                const text=table ? (table==='TA'?'Open takeaway tickets':'Open table '+table) : 'Open '+label;
                $('<a>').attr('href',destination).text(text).appendTo(feed);
            }
            if(r.refresh){
                const status=$('<div aria-live="polite">').appendTo(feed);
                $('<button type="button" data-watch><lang class="lang_watch_orders">Watch orders</lang></button>').appendTo(feed).on('click',function(){
                    if(orderWatch){stopWatch();return;}
                    const button=$(this);button.text(i18n.t('lang_stop_watching', 'Stop watching'));let busy=false;
                    async function refresh(){
                        if(busy||document.hidden)return;
                        busy=true;
                        try{const update=await request('orders/status');if(revision===turn&&orderWatch)status.text(update.answer+' Checked '+new Date().toLocaleTimeString());}
                        catch(error){stopWatch();status.text(error.message);}finally{busy=false;}
                    }
                    orderWatch=setInterval(refresh,20000);refresh();
                });
            }
            if(r.refresh)$('<button type="button"><lang class="lang_refresh_orders">Refresh orders</lang></button>').appendTo(feed).on('click',()=>{input.val('Check new orders');panel.find('form').trigger('submit');});
            if(r.tool==='diagnose_printer')PosnicPro.assistPrinter.show(feed,r,()=>request('printer/sample',{}),()=>access.cloud && access.mode!=='read' && revision===turn);
            if(r.tool==='support')$('<button type="button" class="assist-choose-file" data-assist-support>').append('<lang class="lang_help_feedback">Help &amp; feedback</lang>').appendTo(feed);
            if(['attach','photo','sheet','pdf'].includes(r.tool)){
                const actions=$('<div class="assist-file-actions">').appendTo(feed);
                $('<button type="button" class="assist-choose-file" data-do="attach">')
                    .append(icon('folder'),$('<lang class="lang_choose_file">Choose file</lang>'))
                    .appendTo(actions);
            }
            if(r.tool==='sheet'&&r.priceTemplate)$('<a download="item-prices.csv"><lang class="lang_download_price_csv_template">Download price CSV template</lang></a>').attr('href','data:text/csv;charset=utf-8,itemid%2Cselling_price%0D%0A').appendTo(feed);
            viewSavedRecord(r);
            if(r.proposal){
                approvalButton(feed,'Approve change',revision,async()=>{
                    const saved=await request('reviews/'+encodeURIComponent(r.proposal)+'/confirm',{});
                    if(revision!==turn)return;
                    line(saved.answer);
                    viewSavedRecord(saved);
                    feed.scrollTop(feed[0].scrollHeight);
                });
            }
            if(r.purchase_review){
                approvalButton(feed,'Save purchase order draft',revision,async()=>{
                    const saved=await request('actions/confirm',{token:r.purchase_review});
                    if(revision===turn)draftLinks(feed,saved.output);
                });
            }
            if(r.sale_review){
                approvalButton(feed,'Approve quotation',revision,async()=>{
                    const saved=await request('actions/confirm',{token:r.sale_review});
                    if(revision!==turn)return;
                    line('Quotation saved. Open Quotations to review and convert it at checkout.');
                    if(saved.output?.quotation?.id)draftLinks(feed,saved.output);
                    else recordLink(feed,'#/quotes',i18n.t('lang_open_quotations','Open Quotations'));
                });
            }
            if(r.setting_review){
                const {route,payload}=r.setting_review;
                if(['receipt-footer','receipt-auto-print','response-language'].includes(route)){
                    const apply=$('<button type="button" data-pending-setting><lang class="lang_apply_change">Apply change</lang></button>').appendTo(feed);
                    const status=$('<small role="status">').insertAfter(apply);
                    apply.on('click',async function(){
                        if(this.disabled||revision!==turn||!access.cloud||access.mode==='read')return;
                        apply.attr('aria-busy','true');refreshApprovalButtons();status.text('');
                        try{
                            await request(route,payload,'PATCH');
                            if(revision===turn){apply.remove();status.text(i18n.t('lang_setting_saved', 'Setting saved.'));}
                        }catch(error){
                            if(revision===turn){
                                status.text(error.message);
                                apply.text(i18n.t('lang_retry_change', 'Retry change')).removeAttr('aria-busy');
                                refreshApprovalButtons();
                            }
                        }
                    });
                    refreshApprovalButtons();
                }
            }
            if(r.action && access.cloud && access.mode!=='read'){
                $('<button type="button" class="assist-choose-file">').text(r.action.label).appendTo(feed).on('click',()=>{
                    if(revision!==turn || !access.cloud || access.mode==='read')return;
                    PosnicPro.askposnic.bind();
                    PosnicPro.askposnic.prepareAction(r.action.type);
                });
            }
            feedback(r.exchange_id);
            feed.scrollTop(feed[0].scrollHeight);
        }catch(err){
            if(revision===turn){
                queuePaused=queue.length>0;
                line((err.itemPicker?'Choose the item for '+err.itemPicker.quantity+' × '+err.itemPicker.query+'.':err.message)+(queuePaused?' Review the waiting messages before resuming the queue.':''));
                if(err.status===400&&!attachment){
                    const correction=$('<div class="assist-correction">').appendTo(feed);
                    if(err.itemPicker)itemPicker(correction,err.itemPicker,revision);
                    const edit=$('<button type="button" class="assist-inline-action"><span aria-hidden="true">✎</span><lang class="lang_edit_request">Edit request</lang></button>').appendTo(correction);
                    edit.on('click',()=>{
                        edit.prop('hidden',true);
                        const field=$('<textarea rows="2" maxlength="1000" aria-label="Correct request" data-t-aria-label="lang_correct_request">').val(question).appendTo(correction);
                        $('<button type="button"><lang class="lang_send_correction">Send correction</lang></button>').appendTo(correction).on('click',()=>{
                            const text=field.val().trim();
                            if(!text||revision!==turn)return;
                            correction.remove();queue.unshift({text});renderQueue();drain();
                        });
                        $('<button type="button"><lang class="lang_cancel_title">Cancel</lang></button>').appendTo(correction).on('click',()=>{
                            field.nextAll().addBack().remove();edit.prop('hidden',false).trigger('focus');
                        });
                        field.trigger('focus');
                    });
                }
                renderQueue();
                if(!access.cloud&&/Cloud/.test(err.message))$('<a href="https://www.posnic.com/cloud" target="_blank" rel="noopener noreferrer"><lang class="lang_explore_cloud">Explore Cloud</lang></a>').appendTo(feed);
            }
        }
        finally{pending.remove();if(revision===turn){sending=false;panel.find('form').removeAttr('aria-busy');drain();}}
    }
    $(document).on('posnic:till-locked',clearSession);
    $(window).on('hashchange',visible).on('storage',e=>{
        const key=e.originalEvent.key;
        if([null,'posnic_jwt_token','username'].includes(key))clearSession();
        if([null,'general_settings','branch_id_set'].includes(key))visible();
    }).on('pagehide',()=>capture?.abort());
    $(document).ajaxComplete(visible);reset();visible();
});
