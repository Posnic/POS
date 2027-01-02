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
        "eye": '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
        "approval": '<path d="M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5Z"/><path d="M12 7v5m0 3v.2"/>',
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
    const launcher=$('<button type="button" id="ai-assist-launch" aria-controls="ai-assist-chat" aria-expanded="false" aria-label="Open AI Assist" data-t-aria-label="lang_open_ai_assist" title="AI Assist" data-t-title="lang_ai_assist">').html(icon('spark')).appendTo('body');
    const panel=$(`<section id="ai-assist-chat" aria-label="AI Assist" data-t-aria-label="lang_ai_assist" hidden>
<header><button type="button" data-do="history" aria-label="Chat history" data-t-aria-label="lang_chat_history" title="Chat history" data-t-title="lang_chat_history" aria-expanded="false" aria-controls="assist-drawer">${icon('history')}</button><div class="assist-heading"><strong><lang class="lang_ai_assist">AI Assist</lang> <span class="assist-beta-badge"><lang class="lang_assist_beta">Beta</lang></span></strong><span class="assist-thread-title" dir="auto" hidden></span></div><button type="button" data-do="search" aria-label="Search recent chats" data-t-aria-label="lang_search_recent_chats" title="Search recent chats (Ctrl/⌘ K)" data-t-title="lang_search_recent_chats_ctrl_k">${icon('search')}</button><button type="button" data-do="fresh" aria-label="New chat" data-t-aria-label="lang_new_chat" title="New chat" data-t-title="lang_new_chat">${icon('compose')}</button><button type="button" data-do="capture" hidden aria-label="Save chat screenshot" title="Save chat screenshot" data-t-title="lang_save_chat_screenshot" data-t-aria-label="lang_save_chat_screenshot">${icon('camera')}</button><button type="button" data-do="expand" aria-pressed="false" aria-label="Full screen" title="Full screen" data-t-title="lang_rd_full_screen" data-t-aria-label="lang_rd_full_screen">${icon('expand')}</button><button type="button" data-do="close" aria-label="Close chat" data-t-aria-label="lang_close_chat" title="Close chat" data-t-title="lang_close_chat">${icon('close')}</button></header>
<div class="assist-history-shade" hidden aria-hidden="true"></div><aside id="assist-drawer" aria-label="Chat history" data-t-aria-label="lang_chat_history" hidden><div class="assist-drawer-top"><strong><lang class="lang_recent_chats">Recent chats</lang></strong><button type="button" data-do="history" aria-label="Close chat history" data-t-aria-label="lang_close_chat_history">${icon('close')}</button></div><label class="assist-search">${icon('search')}<input type="search" aria-label="Search recent chats" data-t-aria-label="lang_search_recent_chats" placeholder="Search recent chats" data-t-placeholder="lang_search_recent_chats" maxlength="120"></label><div class="assist-history-status" role="status" aria-atomic="true"></div><div class="assist-history"></div></aside>
<section class="assist-start" aria-label="Start a conversation" data-t-aria-label="lang_start_a_conversation"><h2><lang class="lang_how_can_i_help">How can I help?</lang></h2><button type="button" data-prompt="How do I get started with AI Assist?"><lang class="lang_getting_started">Getting started</lang></button><button type="button" data-prompt="How do I import items?"><lang class="lang_how_do_i_import_items">How do I import items?</lang></button><button type="button" data-prompt="How do I record a cash sale?"><lang class="lang_how_do_i_record_a_cash_sale">How do I record a cash sale?</lang></button></section>
<div class="assist-feed" role="log" tabindex="0" aria-label="Conversation" data-t-aria-label="lang_assist_conversation" aria-live="polite"></div><div class="assist-queue" aria-label="Queued messages" data-t-aria-label="lang_queued_messages" hidden></div>
<form><small class="assist-voice-status" role="status" hidden></small><textarea dir="auto" rows="2" aria-label="Message AI Assist" data-t-aria-label="lang_message_ai_assist" maxlength="1000" placeholder="Message AI Assist…" data-t-placeholder="lang_message_ai_assist_2"></textarea><div class="assist-file-popover" hidden></div><div class="assist-tools">
<button disabled type="button" data-do="attach" aria-label="Add a file or photo" data-t-aria-label="lang_add_a_file_or_photo">${icon('plus')}</button>
<button type="button" class="assist-picker-trigger" data-picker="access" aria-haspopup="dialog" aria-expanded="false" disabled></button>
<button type="button" class="assist-picker-trigger" data-picker="model" aria-haspopup="dialog" aria-expanded="false"></button><input type="file" hidden><button disabled type="button" data-do="mic" aria-label="Dictate" data-t-aria-label="lang_dictate">${icon('mic')}</button><button type="submit" aria-label="Send message" data-t-aria-label="lang_send_message" title="Send message" data-t-title="lang_send_message">${icon('send')}</button></div></form></section>`).appendTo('body');
    let refundStatusIndex=0;
    const feed = panel.find('.assist-feed'), input = panel.find('textarea').first();
    const composer = input.closest('form');
    const expand=panel.find('[data-do=expand]'), captureButton=panel.find('[data-do=capture]');
    function setExpanded(full){
        const label=full?i18n.t('lang_rd_exit_full_screen','Exit full screen'):i18n.t('lang_rd_full_screen','Full screen');
        const key=full?'lang_rd_exit_full_screen':'lang_rd_full_screen';
        panel.toggleClass('assist-expanded',full);
        if(full)panel.attr({role:'dialog','aria-modal':'true'});
        else panel.removeAttr('role aria-modal');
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
        const revision=turn,opening=accessRevision;
        const current=()=>revision===turn && opening===accessRevision && !panel.prop('hidden') && currentChatSession();
        if(!current())return;
        captureButton.prop('disabled',true);
        try{
            await PosnicPro.lazy.load('html2canvas');
            if(!current())return;
            const canvas=await window.html2canvas(panel[0],{scale:1,logging:false,onclone:(doc,copy)=>{
                copy.querySelectorAll('header button,aside,form,.assist-queue,.assist-resize-grip').forEach(el=>el.remove());
                // Size containment collapses the auto-height clone to zero.
                // Keep width queries active while letting the transcript set its height.
                Object.assign(copy.style,{containerType:'inline-size',position:'absolute',inset:'0 auto auto 0',width:panel[0].clientWidth+'px',height:'auto',maxHeight:'none',overflow:'visible'});
                const log=copy.querySelector('.assist-feed');
                Object.assign(log.style,{flex:'none',height:'auto',overflow:'visible'});
                log.scrollTop=0;
                // Canvas rendering needs an RGB fallback for theme colors mixed by CSS.
                copy.querySelectorAll('button').forEach(el=>{el.style.backgroundColor='transparent';el.style.borderColor='currentColor';});
            }});
            if(!current())return;
            const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
            if(!current())return;
            if(!blob)throw Error('Screenshot unavailable');
            const url=URL.createObjectURL(blob),link=document.createElement('a');
            link.href=url;link.download='ai-assist-chat.png';document.body.appendChild(link);link.click();link.remove();
            setTimeout(()=>URL.revokeObjectURL(url),60000);
        }catch(error){if(current())PosnicPro.alert('error',i18n.t('lang_chat_screenshot_failed','Could not save the chat screenshot.'));}
        finally{captureButton.prop('disabled',false);}
    });
    const voiceStatus=panel.find('.assist-voice-status'), mic=panel.find('[data-do=mic]');
    function voiceMessage(text) {voiceStatus.text(text).prop('hidden',!text);}
    const lengthStatus=$('<small role="status" hidden>').insertBefore(input);
    input.on('input',()=>{
        const length=input.val().length, over=length>1000;
        composer.find('[type=submit]').prop('disabled',over);
        feed.find('.assist-saved-report button').prop('disabled',length>0);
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
    // A sign-in in this window can replace the employee ID or Electron
    // session without changing the displayed username or firing storage.
    function desktopSession(){
        try{return localStorage.getItem('posnic_jwt_token');}catch{return null;}
    }
    function chatIdentity(){
        return {name:PosnicPro.local.get('username'),id:PosnicPro.local.get('userid'),session:desktopSession()};
    }
    let chatUser=chatIdentity(), chatScope=null;
    function sameOperator(){
        return chatUser.name===PosnicPro.local.get('username') &&
            chatUser.id===PosnicPro.local.get('userid') && chatUser.session===desktopSession();
    }
    const fileUrls=new Set();
    let receiptContext=null, pendingCash=null, pendingRefund=null, salePicker=null;
    function stopWatch(){clearInterval(orderWatch);orderWatch=null;feed.find('[data-watch]').text(i18n.t('lang_watch_orders', 'Watch orders'));}
    const picker=$('<div class="assist-picker" role="dialog" hidden>').appendTo(composer);
    const accessTrigger=panel.find('[data-picker=access]'),modelTrigger=panel.find('[data-picker=model]');
    let openPicker=null,pickerOpener=null,modelChoice='standard';
    const modes=[
        ['read',i18n.t('lang_read_only','Read only'),i18n.t('lang_assist_read_desc','Look up records and run reports.')],
        ['ask',i18n.t('lang_ask_before_changes','Ask before changes'),i18n.t('lang_assist_ask_desc','Review changes before they are saved.')],
        ['auto',i18n.t('lang_auto_approve_routine_changes','Auto-approve routine changes'),i18n.t('lang_assist_auto_desc','Allow supported changes within your POS permissions.')]
    ];
    function modelPreferenceKey(){
        return 'assist.model.'+JSON.stringify([PosnicPro.local.get('username'),PosnicPro.local.get('branch_id_set')]);
    }
    // Keep the active tab usable when browser privacy settings block storage.
    const temporaryChoices=new Map();
    function rememberChoice(key,value){
        try{sessionStorage.setItem(key,value);temporaryChoices.delete(key);}
        catch{temporaryChoices.set(key,value);}
    }
    function readChoice(key){
        if(temporaryChoices.has(key))return temporaryChoices.get(key);
        try{return sessionStorage.getItem(key);}catch{return null;}
    }
    function modelOptions(){
        const providers={bedrock:'AWS Bedrock',openai:'OpenAI',anthropic:'Anthropic',openrouter:'OpenRouter',compatible:'Custom endpoint'};
        const provider=m=>providers[m.provider]||'Provider';
        return [
            ['standard',access.models?.standardLabel||'Standard',i18n.t('lang_assist_standard_desc','Included with your plan.')],
            ...(access.models?.assigned||[]).map(m=>[m.id,m.label,provider(m)+' · '+i18n.t('lang_assist_managed_model','Managed by Posnic')]),
            ...(access.models?.shop||[]).map(m=>[m.id,m.label,provider(m)+' · '+i18n.t('lang_assist_shop_account','Shop provider account')]),
            ...(access.models?.premium ? [['premium',access.models?.premiumLabel||'Advanced',i18n.t('lang_assist_paid_desc','Enabled for this shop.')]] : [])
        ];
    }
    function effortLevels(id=modelChoice,catalog){
        const levels=id==='standard'?access.models?.standardEfforts:
            catalog?catalog.get(id):(access.models?.assigned||[]).find(m=>m.id===id)?.efforts;
        return ['low','medium','high'].filter(level=>Array.isArray(levels)&&levels.includes(level));
    }
    function currentEffort(){
        const saved=readChoice(modelPreferenceKey()+'.effort.'+modelChoice);
        return effortLevels().includes(saved)?saved:'default';
    }
    function modelRequest(){
        const effort=currentEffort();
        return {assist_model:modelChoice,...(effort==='default'?{}:{assist_effort:effort})};
    }
    function updatePickers(){
        const mode=modes.find(([id])=>id===(access.mode||'ask'));
        const label=access.cloud===false?i18n.t('lang_assist_knowledge_only','Knowledge only'):mode?.[1]||modes[1][1];
        accessTrigger.text(label).attr('title',label);
        const options=modelOptions();
        const model=options.find(([id])=>id===modelChoice);
        const effort=currentEffort();
        const duplicate=model && options.some(([id,label])=>id!==modelChoice && label.toLowerCase()===model[1].toLowerCase());
        const origin=duplicate ? (modelChoice.startsWith('shop-')?i18n.t('lang_shop','Shop'):'Posnic')+' · ' : '';
        const selected=origin+(model?.[1]||'Standard')+(effort==='default'?'':' · '+effort);
        const description=[selected,model?.[2],i18n.t('lang_assist_choose_model','Choose model')].filter(Boolean).join(' · ');
        modelTrigger.text(selected).attr({'title':description,'aria-label':description});
    }
    // Translated mode labels and provider names can wrap onto several lines.
    // Anchor the popup above the actual toolbar, even after a workspace resize.
    const pickerTools=composer.find('.assist-tools')[0];
    function fitPicker(){
        if(!openPicker || !pickerTools.getClientRects().length)return;
        const formTop=composer[0].getBoundingClientRect().top;
        const headerBottom=panel.find('header')[0].getBoundingClientRect().bottom;
        const edge=formTop-headerBottom>=360?formTop-7:pickerTools.getBoundingClientRect().top-5;
        const bottom=composer[0].getBoundingClientRect().bottom-edge;
        const room=edge-panel[0].getBoundingClientRect().top-8;
        const belowHeader=edge-headerBottom-5;
        picker.css({bottom:Math.ceil(bottom),maxHeight:Math.max(0,Math.floor(Math.min(440,belowHeader>=160?belowHeader:room)))});
    }
    const pickerResize=typeof ResizeObserver==='function'?new ResizeObserver(fitPicker):null;
    function closePicker(restore=false){
        pickerResize?.disconnect();
        const trigger=pickerOpener?.[0]?.isConnected?pickerOpener:(openPicker==='model'?modelTrigger:accessTrigger);
        pickerOpener=null;
        picker.prop('hidden',true).empty();openPicker=null;
        input.removeAttr('inert');
        panel.find('[data-picker],[data-assist-approval-picker]').attr('aria-expanded','false');
        if(restore)trigger.trigger('focus');
    }
    function showPicker(kind,opener){
        const toggle=openPicker===kind;closePicker();if(toggle)return;
        openPicker=kind;
        input.attr('inert','');
        const isModel=kind==='model',trigger=opener||(isModel?modelTrigger:accessTrigger);
        pickerOpener=trigger;
        trigger.attr('aria-expanded','true');
        const heading=isModel?i18n.t('lang_assist_choose_model','Choose model'):i18n.t('lang_assist_approval_mode','Approval mode');
        picker.attr('aria-label',heading).toggleClass('assist-model-picker',isModel).prop('hidden',false);
        fitPicker();
        for(const el of [panel[0],composer[0],pickerTools])pickerResize?.observe(el);
        $('<strong>').text(heading).appendTo(picker);
        if(isModel&&effortLevels().length){
            const group=$('<fieldset class="assist-effort">').appendTo(picker);
            const current=modelOptions().find(([id])=>id===modelChoice);
            const legend=$('<legend>').text(i18n.t('lang_reasoning_effort','Reasoning effort')+' · ').appendTo(group);
            $('<b>').text(current[1]).attr('title',current[1]+' · '+current[2]).appendTo(legend);
            for(const value of ['default',...effortLevels()]){
                const button=$('<button type="button">').text(value[0].toUpperCase()+value.slice(1))
                    .attr('aria-pressed',String(currentEffort()===value)).appendTo(group);
                button.on('click',()=>{
                    rememberChoice(modelPreferenceKey()+'.effort.'+modelChoice,value);
                    group.find('button').attr('aria-pressed','false');button.attr('aria-pressed','true');updatePickers();
                });
            }
        }
        const catalog=new Map((isModel?access.models?.assigned||[]:[]).map(m=>[m.id,m.efforts]));
        function chooseModel(id,effort){
            if(effort!==undefined)rememberChoice(modelPreferenceKey()+'.effort.'+id,effort);
            modelChoice=id;
            rememberChoice(modelPreferenceKey(),id);
            updatePickers();
            closePicker(true);
        }
        function selectEffort(id,label,description,levels,origin){
            const editor=$('<section class="assist-effort-editor">').appendTo(picker);
            const title=i18n.t('lang_reasoning_effort','Reasoning effort');
            picker.attr('aria-label',title+' · '+label);
            const back=$('<button type="button" class="assist-inline-action">').text('‹ '+heading).appendTo(editor);
            $('<strong>').text(label).appendTo(editor);
            $('<small>').text(description).appendTo(editor);
            $('<p>').text(i18n.t('lang_assist_select_effort','Choose a reasoning level to use this model.')).appendTo(editor);
            const saved=readChoice(modelPreferenceKey()+'.effort.'+id);
            const active=levels.includes(saved)?saved:'default';
            const choices=$('<div role="group">').attr('aria-label',title).appendTo(editor);
            for(const level of ['default',...levels]){
                $('<button type="button">').text(level[0].toUpperCase()+level.slice(1))
                    .attr('aria-pressed',String(level===active)).appendTo(choices)
                    .on('click',()=>chooseModel(id,level));
            }
            function cancel(){
                editor.remove();
                picker.attr('aria-label',heading);
                origin.trigger('focus');
            }
            back.on('click',cancel);
            editor.on('keydown',e=>{
                if(e.originalEvent?.isComposing)return;
                if(['Escape','ArrowLeft'].includes(e.key)){
                    e.preventDefault();e.stopPropagation();
                    if(!e.originalEvent?.repeat)cancel();
                }
                if(['ArrowDown','ArrowUp'].includes(e.key)){
                    e.preventDefault();e.stopPropagation();
                    const buttons=choices.children(),i=buttons.index(e.target);
                    buttons.eq(e.key==='ArrowDown'?(i+1)%buttons.length:(i<=0?-1:i-1)).trigger('focus');
                }
            });
            choices.find('[aria-pressed=true]').trigger('focus');
        }
        const search=isModel?$('<input type="search">').attr({'aria-label':heading,placeholder:i18n.t('lang_assist_search_models','Search models')}).appendTo(picker):null;
        const rows=$('<div>').appendTo(picker);
        const status=isModel?$('<small class="assist-model-status" role="status">').appendTo(picker):null;
        // Provider IDs and display names often differ in spacing. Keep version dots significant.
        const searchText=value=>value.normalize('NFKC').toLowerCase().replace(/[-_/·\u2013\u2014\s]+/g,' ').trim();
        function render(){
            rows.empty().scrollTop(0);
            const needle=searchText(String(search?.val()||''));
            const words=needle.split(' ');
            picker.children('.assist-effort').prop('hidden',!!needle);
            const choices=isModel?modelOptions():modes;
            for(const [id,label,description] of choices){
                if(needle){
                    // Accept compact model names while keeping version dots and field boundaries.
                    const fields=[label,...description.split(' · ')].map(value=>searchText(value).replace(/ /g,''));
                    if(!words.every(word=>fields.some(field=>field.includes(word))))continue;
                }
                const selected=id===(isModel?modelChoice:access.mode);
                const levels=isModel?effortLevels(id,catalog):[];
                const host=levels.length&&(!selected||needle)?$('<div class="assist-model-option">').appendTo(rows):rows;
                const row=$('<button type="button" class="assist-picker-row">').attr('aria-pressed',String(selected)).appendTo(host);
                if(host!==rows){
                    const action=i18n.t('lang_assist_effort_action','Effort');
                    const option=$('<button type="button" class="assist-model-effort" tabindex="-1">').text(action)
                        .attr('aria-label',[action,label,description].join(' · ')).appendTo(host);
                    option.on('click',()=>selectEffort(id,label,description,levels,option));
                    row.on('keydown',e=>{
                        if(e.key==='ArrowRight'&&!e.originalEvent?.isComposing){e.preventDefault();selectEffort(id,label,description,levels,row);}
                    });
                }
                const glyph=isModel?'spark':({read:'eye',ask:'approval',auto:'steer'})[id];
                $('<span class="assist-choice-icon">').html(icon(glyph)).appendTo(row);
                const text=$('<span class="assist-choice-text">').appendTo(row);
                $('<b>').text(label).appendTo(text);$('<small>').text(description).appendTo(text);
                if(selected)row.append(icon('check'));
                row.on('click',()=>{
                    if(isModel)return chooseModel(id);
                    closePicker(true);
                    if(id!==access.mode)changeAccess(id);
                });
            }
            if(status){
                // Keep the catalog a single Tab stop even with hundreds of models.
                const buttons=rows.find('button.assist-picker-row');
                const selected=buttons.filter('[aria-pressed=true]');
                buttons.attr('tabindex','-1');
                (selected.length?selected:buttons.first()).attr('tabindex','0').siblings('.assist-model-effort').attr('tabindex','0');
                const count=buttons.length;
                status.text(!count?i18n.t('lang_assist_no_models','No matching models'):
                    !needle?'':count===1?i18n.t('lang_assist_one_match','1 match'):count+' '+i18n.t('lang_assist_models_found','matches'));
            }
        }
        render();
        if(search){
            rows.on('focusin','button',function(){
                rows.find('[tabindex=0]').attr('tabindex','-1');
                $(this).attr('tabindex','0').siblings('.assist-model-effort').attr('tabindex','0');
                if(this.matches('.assist-model-effort'))$(this).siblings('.assist-picker-row').attr('tabindex','0');
            });
            if(access.models?.canConfigure)$('<a class="assist-picker-row" href="#/settings/ai">').text('＋ Add your model').appendTo(picker).on('click',()=>{PosnicPro.openAssistModelEditor = true;
                closePicker();
                setOpen(false);
                if(location.hash==='#/settings/ai') PosnicPro.settings.openSection('ai');});
            search.on('input',render).trigger('focus');
            const selected=rows.find('[aria-pressed=true]')[0];
            if(selected && rows[0].scrollHeight>rows[0].clientHeight){
                rows[0].scrollTop=selected.getBoundingClientRect().top-rows[0].getBoundingClientRect().top-4;
            }
        }else rows.find('[aria-pressed=true]').trigger('focus');
    }
    updatePickers();
    panel.on('click','[data-picker]',function(){showPicker(this.dataset.picker);});
    picker.on('keydown',e=>{
        if(e.originalEvent?.isComposing)return;
        if(e.key==='Enter'&&e.originalEvent?.repeat){e.preventDefault();return;}
        if(e.key==='Escape'){
            e.preventDefault();e.stopPropagation();
            if(e.originalEvent?.repeat)return;
            const search=picker.find('input[type=search]');
            if(search.val())search.val('').trigger('input').trigger('focus');
            else closePicker(true);
            return;
        }
        if($(e.target).is('button.assist-picker-row')&&['Home','End'].includes(e.key)){
            e.preventDefault();
            picker.find('button.assist-picker-row:enabled').eq(e.key==='Home'?0:-1).trigger('focus');
            return;
        }
        if(!$(e.target).closest('.assist-effort').length&&['ArrowDown','ArrowUp'].includes(e.key)){
            e.preventDefault();const buttons=picker.find('.assist-picker-row:enabled'),i=buttons.index($(e.target).closest('.assist-model-option').find('.assist-picker-row').get(0)||document.activeElement);
            if(buttons.length){
                const next=e.key==='ArrowDown'?(i+1)%buttons.length:(i<=0?buttons.length-1:i-1);
                buttons.eq(next).trigger('focus');
            }
        }
        if(e.key==='Enter'&&e.target.type==='search'){
            e.preventDefault();
            const matches=picker.find('button.assist-picker-row:enabled');
            if(matches.length===1)matches.trigger('click');
            else if(matches.length>1){
                picker.find('.assist-model-status').text(i18n.t('lang_assist_select_match','Choose a model from the results.'));
                matches.first().trigger('focus');
            }
        }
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
        if(!currentChatSession())throw Error('The active sign-in or outlet changed.');
        const issuedScope=scopeRevision;
        if(url==='ask' && feed.children('.assist-outlet-report').length)
            data={...data,recheck_outlets:true};
        // A history, preview or approval response can arrive before the
        // dashboard reports a sign-in change. Discard it before rendering.
        const stillCurrent=()=>issuedScope===scopeRevision && currentChatSession();
        const itemSearch=['cash-sales/search','physical-stock/search','reports/item-options','purchases/search'].includes(url);
        return new Promise((resolve,reject) => PosnicPro.request({
            url:'ask-posnic/'+url,
            ...(chatScope?{assistScope:chatScope}:{}),
            quietForbiddenCodes:['ASSIST_OPERATOR_INACTIVE','ASSIST_PAIRING_CHANGED'],
            method:method||(data?'POST':'GET'), ...(itemSearch?{quietStatuses:[400,409,429,500,502,503,504]}:/^(?:physical-stock|transfers)\/[a-f0-9]+\/(?:confirm|cancel)$/.test(url)?{quietStatuses:[400,403,404,409,429,500,502,503,504]}:['receipt-footer','receipt-auto-print','response-language','restaurant/enable','cash-sales/preview','cash-sales/calculate'].includes(url)||/^cash-sales\/[^/]+\/(?:confirm|hold|repair-stock)$/.test(url)||/^reviews\/[a-f0-9]{24}\/confirm$/i.test(url)?{quietStatuses:[400,409,422,429,500,502,503,504]}:url.startsWith('actions/')?{quietStatuses:[400,403,404,409,422,429,500,502,503,504]}:url.startsWith('files/')?{quietStatuses:[400,409,503]}:url.startsWith('access?check=')?{timeout:10000,quietStatuses:[401,403,429,500,502,503,504]}:url==='ask'?{quietStatuses:[400,409,429,503]}:['reports/supplier-prices','reports/supplier-balances','reports/purchase-orders','reports/stock-planning','reports/stock-movements/verify','reports/product-ranking','reports/sales','reports/earnings','reports/tax','reports/expenses','reports/purchase-review','reports/accounts','reports/registers','reports/settlements','reports/cash-flow','reports/business-health','reports/customer-profile','reports/payment-reminders/verify','expenses/decision'].includes(url)?{quietStatuses:[400,403,409,429,500,502,503,504]}:(url.startsWith('history')||url.startsWith('documents/'))?{quietStatuses:[400,403,404,429,500,502,503,504]}:{}), ...(data?{data:JSON.stringify(data)}:{}) },
            r => {
                if(!stillCurrent())return reject(Error('The active sign-in or outlet changed.'));
                applyReportRestrictions(url,r);
                if(r?.type==='success')resolve(r.data);
                else reject(Object.assign(new Error(r?.message || 'Request failed.'),{code:r?.code}));
            },
            xhr => {
                if(!stillCurrent())return reject(Error('The active sign-in or outlet changed.'));
                applyReportRestrictions(url,xhr?.responseJSON);
                const error=Object.assign(new Error(xhr?.responseJSON?.message || 'AI Assist is unavailable.'),{code:xhr?.responseJSON?.code,status:xhr?.status,retrySeconds:xhr?.responseJSON?.retry_after_seconds,requestRoute:url,unavailableLine:xhr?.responseJSON?.unavailable_line,canRepairStock:xhr?.responseJSON?.can_repair_stock===true,reviewNumber:xhr?.responseJSON?.review_number,itemPicker:xhr?.responseJSON?.item_picker,paymentChoices:xhr?.responseJSON?.payment_choices});
                if(error.status===403 &&
                    ['ASSIST_OPERATOR_INACTIVE','ASSIST_PAIRING_CHANGED'].includes(error.code)){
                    // Invalidate the current turn before a failed approval can offer
                    // a retry or drain queued prompts into a different session.
                    const restore=panel[0].contains(document.activeElement);
                    clearSession();
                    if(restore)launcher.trigger('focus');
                    PosnicPro.alert?.('error',error.code==='ASSIST_OPERATOR_INACTIVE'
                        ?i18n.t('lang_assist_inactive','AI Assist requires an active employee account. Contact your shop administrator.')
                        :i18n.t('lang_assist_reconnect','The shop, outlet or employee changed. Reconnect and check pending transactions before retrying.'));
                }
                reject(error);
            }));
    }
    const start=panel.find('.assist-start'), title=panel.find('.assist-thread-title');
    panel.on('click','[data-prompt]',function(){input.val(this.dataset.prompt).trigger('input').trigger('focus');});
    function line(text, user=false, local=false) {
        start.prop('hidden',true);
        if(user&&!title.text())title.text(text).attr('title',text).prop('hidden',false);
        const message=$('<div dir="auto">').addClass(user?'assist-user':'assist-answer').toggleClass('assist-device-only',local).text(text).appendTo(feed);
        if(!user&&!local)PosnicPro.palette?.linkPageMentions?.(message[0]);
        feed.scrollTop(feed[0].scrollHeight);
        return message;
    }
    let tenderFeedbackId = 0;
    // Keep what the cashier typed on screen and send only decimal ASCII to checkout.
    // Map positional digits explicitly. Grouping marks, signs, exponents and
    // compatibility characters such as superscripts must still fail validation.
    const tenderDigits = new Map([['٫', '.']]);
    for (const zero of '٠۰०০੦૦୦௦౦೦൦෦๐໐၀០０') {
        for (let n = 0; n < 10; n++) tenderDigits.set(String.fromCodePoint(zero.codePointAt(0) + n), String(n));
    }
    function decimalTender(text) {
        return text.replace(/[^0-9.]/gu, ch => tenderDigits.get(ch) ?? ch);
    }
    function tenderAmount(input, digits) {
        const text = decimalTender(input.value);
        const [whole, fraction = ''] = text.split('.');
        if (input.validity.badInput || (text && (!/^\d+(?:\.\d+)?$/.test(text) || fraction.length > digits))) {
            return {error: i18n.t('lang_assist_tender_precision','Enter an amount with up to {digits} decimal places.').replace('{digits}',digits)};
        }
        const minor = Number(whole + fraction.padEnd(digits, '0'));
        if (!Number.isSafeInteger(minor)) return {error: i18n.t('lang_assist_invalid_tender_amount','Enter a valid payment amount.')};
        return {minor};
    }
    function splitMinor(split) {
        if (!Number.isFinite(split.total) || split.total<=0 || !Number.isInteger(split.digits) ||
            split.digits<0 || split.digits>4) return 0;
        const fixed=split.total.toFixed(split.digits);
        const units=Number(fixed.replace('.',''));
        return Number(fixed)===split.total && Number.isSafeInteger(units) ? units : 0;
    }
    function validSplitTerms(split) {
        return Array.isArray(split.methods) && split.methods.length >= 2 &&
            split.methods.every(method => typeof method === 'string' && method.trim()) &&
            new Set(split.methods.map(method => method.trim().toLowerCase())).size === split.methods.length &&
            splitMinor(split)>=split.methods.length &&
            typeof split.currency === 'string' && Boolean(split.currency.trim());
    }
    function validSplitForm(split) {
        return validSplitTerms(split) && typeof split.review === 'string' && /^[a-f\d]{24}:\d+$/i.test(split.review);
    }
    function splitBalance(bill,digits) {
        const draft=bill.split_draft;
        if(!draft || typeof draft!=='object' || Array.isArray(draft) || bill.credit || bill.allocation ||
            bill.payment_method || Object.keys(draft).length<2 || (bill.total!==0 && !splitMinor({total:bill.total,digits})))return null;
        let paid=0;
        for(const [method,total] of Object.entries(draft)){
            const amount=splitMinor({total,digits});
            if(!method.trim() || !amount || !Number.isSafeInteger(paid+=amount))return null;
        }
        return splitMinor({total:bill.total,digits})-paid;
    }
    function consistentAllocation(bill,digits) {
        if(Object.hasOwn(bill,'split_draft'))return Boolean(splitBalance(bill,digits));
        if (!Object.hasOwn(bill,'allocation')) return true;
        if (bill.credit || bill.payment_method || !bill.allocation || typeof bill.allocation!=='object' ||
            Array.isArray(bill.allocation) || !validSplitTerms({methods:Object.keys(bill.allocation),
                total:bill.total,digits,currency:bill.currency})) return false;
        let remaining=splitMinor({total:bill.total,digits});
        for(const value of Object.values(bill.allocation)){
            const units=splitMinor({total:value,digits});
            if(!units || units>remaining)return false;
            remaining-=units;
        }
        return remaining===0;
    }
    function validSupplierReview(row,amount,reference,data){
        if(!row || !data || typeof data.token!=='string' || !data.token ||
            data.invoice!==row[0] || data.supplier!==row[1] || data.currency!==row[2] ||
            data.previous!==row[4] || data.reference!==reference || !reference)return false;
        const digits=String(row[4]).split('.')[1]?.length||0;
        if(digits>4)return false;
        function minor(value){
            if(typeof value!=='string' || !/^\d{1,16}(\.\d{1,4})?$/.test(value))return NaN;
            const [units,fraction='']=value.split('.');
            const n=Number(units+fraction.padEnd(digits,'0'));
            return fraction.length<=digits && Number.isSafeInteger(n)?n:NaN;
        }
        const change=minor(amount),paid=minor(data.paid),due=minor(data.due);
        return change>0 && change===minor(data.amount) && minor(row[4])+change===paid &&
            minor(row[6])-change===due && paid+due+minor(row[5])===minor(row[3]);
    }

    function supplierPayment(cell,id,scope,card,view){
        if(!access.cloud || access.mode==='read' || !scope?.signature)return;
        const trigger=$('<button type="button" class="assist-inline-action">').text(i18n.t('lang_record_payment', 'Record payment')).appendTo(cell);
        const generation=scopeRevision;
        trigger.on('click',()=>{
            const revision=turn;
            const current=()=>generation===scopeRevision && revision===turn && card[0].isConnected &&
                String(PosnicPro.local.get('branch_id_set'))===scope.branch_id;
            if(!current() || access.mode==='read' || changingAccess)return;
            card.find('.assist-supplier-payment').remove();
            const selected=view.rows[view.orderIds.indexOf(id)];
            let form=$('<form class="assist-supplier-payment assist-payment-entry">')
                .attr('aria-label','Supplier payment for '+selected[0]+' · '+selected[1]).appendTo(card);
            $('<strong>').text(selected[0]+' · '+selected[1]).appendTo(form);
            $('<strong>').text('Balance due · '+selected[2]+' '+selected[6]).appendTo(form);
            $('<small>').text(i18n.t('lang_enter_only_the_new_payment_this_records_mo', 'Enter only the new payment. This records money already paid and does not transfer funds.')).appendTo(form);
            const field=(label,attrs)=>$('<input required>').attr(attrs).appendTo($('<label>').text(label).appendTo(form));
            const amount=field('Amount paid now',{inputmode:'decimal',maxlength:18,autocomplete:'off'});
            const reference=field('Payment reference',{maxlength:120,autocomplete:'off'});
            const status=$('<div role="status">').appendTo(form);
            const actions=$('<div class="assist-record-actions">').appendTo(form);
            const review=$('<button type="submit">').text(i18n.t('lang_kot_workspace_review', 'Review payment')).appendTo(actions);
            const cancel=$('<button type="button">').text(i18n.t('lang_cancel_title', 'Cancel')).appendTo(actions).on('click',()=>{form.remove();trigger.trigger('focus');});
            if(view.openPayment && view.amount)amount.val(view.amount);
            if(view.openPayment && view.reference)reference.val(view.reference);
            (amount.val()?(reference.val()?review:reference):amount).trigger('focus');
            form.on('submit',async event=>{
                event.preventDefault();
                if(!current() || changingAccess || access.mode==='read' || review.prop('disabled'))return;
                const fields=amount.add(reference).add(review).prop('disabled',true);
                status.text('Checking the purchase…');
                try{
                    const data=await request('supplier-payments/review',{id,signature:scope.signature,...(scope.supplier?{supplier:scope.supplier}:{}),
                        amount:amount.val().trim(),reference:reference.val().trim()});
                    if(!current() || !form[0].isConnected)return;
                    if(!validSupplierReview(selected,amount.val().trim(),reference.val().trim(),data))
                        throw Error('The payment review does not match your entry. Check the purchase and amount.');
                    review.hide();
                    form.children('label,small,strong').hide();
                    status.empty().attr('tabindex',-1);
                    $('<strong>').text(data.invoice+' · '+data.supplier).appendTo(status);
                    const totals=$('<dl class="assist-payment-review">').appendTo(status);
                    for(const [label,value] of [['Reference',data.reference],['Previously paid',data.previous],
                        ...(Number(selected[5])>0?[['Return credit',selected[5]]]:[]),
                        ['Payment',data.amount],['New paid total',data.paid],['Balance due',data.due]]){
                        const row=$('<div>').appendTo(totals);
                        $('<dt>').text(label).appendTo(row);
                        $('<dd>').text(label==='Reference'?value:data.currency+' '+value).appendTo(row);
                    }
                    $('<small>').text(i18n.t('lang_record_money_already_paid_no_funds_will_be', 'Record money already paid. No funds will be transferred.')).appendTo(status);
                    const edit=$('<button type="button">').text(i18n.t('lang_edit_title', 'Edit')).prependTo(actions).on('click',()=>{
                        actions.find('[data-pending-change]').remove();
                        fields.prop('disabled',false);
                        form.children('label,small,strong').show();
                        review.show();edit.remove();status.empty();amount.trigger('focus');
                    });
                    const confirmPayment=approvalButton(actions,'Confirm payment record',revision,async()=>{
                        if(!current() || !form[0].isConnected)return;
                        cancel.add(edit).prop('disabled',true);
                        card.find('.assist-inline-action').prop('disabled',true);
                        const body={token:data.token};
                        const matches=saved=>saved?.paid===Number(data.paid) && saved?.due===Number(data.due);
                        let verified=false,checkStatus=true;
                        try{
                            verified=matches(await request('supplier-payments/confirm',body));
                        }catch(error){
                            checkStatus=!(error.status>=400 && error.status<500 && error.status!==408);
                        }
                        // A lost acknowledgement may follow a committed payment. Recovery
                        // must use only the signed status lookup, never another confirmation.
                        const attached=()=>generation===scopeRevision && form[0].isConnected &&
                            String(PosnicPro.local.get('branch_id_set'))===scope.branch_id;
                        async function lookup(){
                            try{
                                const check=await request('supplier-payments/status',body);
                                return check?.verified===true && matches(check);
                            }catch(error){
                                if([400,401,403,404,410].includes(error.status))checkStatus=false;
                                return false;
                            }
                        }
                        if(!attached())return;
                        if(!verified && checkStatus){
                            status.text('Checking the payment record…');
                            verified=await lookup();
                        }
                        if(!attached())return;
                        const outcome=$('<div class="assist-supplier-payment assist-payment-entry" role="group">')
                            .attr('aria-label','Payment record for '+data.invoice+' · '+data.reference);
                        form.replaceWith(outcome);
                        form=outcome;
                        const message=$('<strong tabindex="-1">').appendTo(form);
                        $('<div>').text(data.invoice+' · '+data.supplier).appendTo(form);
                        const receipt=$('<div class="assist-payment-reference">').appendTo(form);
                        $('<span>').text(data.reference).appendTo(receipt);
                        $('<span>').text(data.currency+' '+data.amount).appendTo(receipt);
                        const recheck=$('<button type="button" class="assist-payment-recheck">').text(i18n.t('lang_check_payment_status', 'Check payment status')).appendTo(form);
                        const links=$('<div class="assist-record-actions">').appendTo(form);
                        recordLink(links,'#/purchaseorders/'+id,'Open purchase');
                        $('<button type="button" class="assist-inline-action">').text(i18n.t('lang_refresh_balances', 'Refresh balances')).appendTo(links)
                            .on('click',()=>{
                                if(!attached() || sending || pendingCash?.awaitingResolution())return;
                                enqueue({text:'Show pending supplier payments'});
                                renderQueue();drain();
                            });
                        function showOutcome(){
                            message.attr('role',verified?'status':'alert').text(verified?
                                'Payment recorded on '+data.invoice+'. Balance at recording · '+data.currency+' '+data.due:
                                'Unable to verify. Do not record this payment again.');
                            if(verified || !checkStatus)recheck.remove();
                            else recheck.prop('disabled',false).removeAttr('aria-busy');
                            message[0].focus({preventScroll:true});
                            form[0].scrollIntoView({block:'start',behavior:'instant'});
                        }
                        recheck.on('click',async()=>{
                            if(!attached() || recheck.prop('disabled') || changingAccess)return;
                            recheck.prop('disabled',true).attr('aria-busy','true');
                            message.attr('role','status').text('Checking the payment record…');
                            verified=await lookup();
                            if(attached())showOutcome();
                        });
                        showOutcome();
                    });
                    confirmPayment.addClass('assist-payment-confirm');
                    $('<span>').text(data.invoice+' · '+data.currency+' '+data.amount).appendTo(confirmPayment);
                    status.trigger('focus');
                    form[0].scrollIntoView({block:'center',behavior:'instant'});
                }catch(error){
                    if(current()){fields.prop('disabled',false);status.text(error.message);}
                }
            });
        });
        if(view.openPayment && scope.selected===id)trigger.trigger('click');
    }
    // A bridge can only be shown when the rounded components explain the entire change.
    function waterfallSteps(view,index) {
        const bridge=view.waterfall;
        const digits=view.currencyDigits;
        if(!bridge || !Number.isInteger(digits) || digits<0 || digits>4 ||
            typeof bridge.unit!=='string' || !bridge.unit.trim() || !view.rows.length || view.rows.length>12)return null;
        const factor=10**digits;
        const minor=n=>{
            const scaled=n*factor;
            return Number.isFinite(n) && Math.abs(scaled-Math.round(scaled))<1e-6 ? Math.round(scaled) : NaN;
        };
        let balance=minor(bridge.start);
        const end=minor(bridge.end);
        const steps=[{name:'Previous',from:0,to:balance,total:true}];
        for(const row of view.rows){
            const from=balance;
            balance+=minor(row[index]);
            steps.push({name:row[0],from,to:balance});
        }
        if(balance!==end || steps.some(s=>![s.from,s.to,s.to-s.from].every(Number.isSafeInteger)))return null;
        steps.push({name:'Current',from:0,to:end,total:true});
        return steps;
    }

    // Scrolling changes the target beneath a stationary pointer. Only deliberate
    // movement, keyboard focus or activation should update the inspected row.
    function chartHover(event) {
        const pointer=event.originalEvent;
        return pointer?.pointerType==='mouse' && (pointer.movementX || pointer.movementY);
    }
    function drawWaterfall(pane,view,steps) {
        const digits=view.currencyDigits;
        const format=value=>(value/10**digits).toLocaleString(reportLocale(),{minimumFractionDigits:digits,maximumFractionDigits:digits});
        const min=Math.min(...steps.map(s=>s.to),0);
        const max=Math.max(...steps.map(s=>s.to),0);
        const position=value=>max===min?50:100*(value-min)/(max-min);
        const figure=$('<div class="assist-waterfall" role="group">').attr('aria-label',view.title).appendTo(pane);
        $('<strong>').text('Change · '+view.waterfall.unit).appendTo(figure);
        $('<small>').text(view.waterfall.period||'Previous to current period').appendTo(figure);
        const list=$('<div>').appendTo(figure);
        const detail=$('<output aria-live="polite">').appendTo(figure);
        for(const [stepIndex,step] of steps.entries()) {
            const value=step.to-step.from;
            const button=$('<button type="button">').appendTo(list);
            const label=(value>0&&!step.total?'+':'')+format(value);
            $('<span>').text(step.name).appendTo(button);
            const track=$('<span class="assist-water-track" aria-hidden="true">').appendTo(button);
            $('<i>').css('left',position(0)+'%').appendTo(track);
            const a=position(step.from),b=position(step.to);
            $('<b>').css({left:Math.min(a,b)+'%',width:Math.abs(a-b)+'%',backgroundColor:step.total?'#245da9':value<0?'#b73e26':'#137355'}).appendTo(track);
            $('<span>').text(label).appendTo(button);
            const hint=step.name+' · '+(step.total?format(step.to):format(step.from)+' → '+format(step.to))+' '+view.waterfall.unit;
            button.attr('aria-label',step.name+' '+label+' '+view.waterfall.unit).on('pointermove focus click',event=>{
                if(event.type==='pointermove' && !chartHover(event))return;
                // The opening and closing balances are derived, not rows of change.
                pane.data('sourceRow',step.total ? null : stepIndex-1);
                detail.text(hint);
            });
        }
        detail.text(i18n.t('lang_select_a_row_to_see_the_balance_at_that_st', 'Select a row to see the balance at that step.'));
    }

    function calendarSeries(view,index) {
        if(view.timeAxis!=='day'||!view.calendar||view.rows.length<1)return;
        const tick=value=>{
            if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return NaN;
            const date=new Date(value);
            return Number.isFinite(+date)&&date.toISOString().startsWith(value)?+date/86400000:NaN;
        };
        const start=tick(view.calendar.from),end=tick(view.calendar.to);
        if(!Number.isInteger(start)||!Number.isInteger(end)||end<start||end-start>368)return;
        const points=new Map();
        let previous=start-1,peak=0;
        for(const row of view.rows){
            const day=tick(row[0]);
            if(!Number.isInteger(day)||day<=previous||day>end||!Number.isFinite(row[index]))return;
            points.set(day,row);
            peak=Math.max(peak,Math.abs(row[index]));
            previous=day;
        }
        return {start,end,points,peak};
    }

    function drawCalendar(pane,view,index,series,inspectRow){
        const {start,end,points,peak}=series;
        const date=day=>new Date(day*86400000);
        const iso=day=>date(day).toISOString().slice(0,10);
        const month=day=>iso(day).slice(0,7);
        const locale=new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'});
        const digits=Number.isInteger(view.currencyDigits)&&view.currencyDigits>=0&&view.currencyDigits<=4?view.currencyDigits:2;
        const amount=new Intl.NumberFormat(reportLocale(),{minimumFractionDigits:digits,maximumFractionDigits:digits});
        const root=$('<div class="assist-calendar">').appendTo(pane);
        $('<small>').text(view.columns[index]+' · '+iso(start)+' – '+iso(end)).appendTo(root);
        const header=$('<div class="assist-month-nav">').appendTo(root);
        const back=$('<button type="button" aria-label="Previous month" data-t-aria-label="lang_previous_month">‹</button>').appendTo(header);
        const caption=$('<strong>').appendTo(header);
        const forward=$('<button type="button" aria-label="Next month" data-t-aria-label="lang_next_month">›</button>').appendTo(header);
        const grid=$('<div class="assist-month-days" role="group">').appendTo(root);
        const output=$('<output aria-live="polite" aria-atomic="true">').appendTo(root);
        const inspect=$('<button type="button" class="assist-inline-action assist-inspect-date">')
            .text(i18n.t('lang_assist_view_in_table','View in table')).appendTo(root)
            .on('click',()=>{
                const position=view.rows.indexOf(points.get(selected));
                if(position>=0)inspectRow(position);
            });
        const key=$('<div class="assist-calendar-key">').appendTo(root);
        function describe(day){
            const row=points.get(day);
            return iso(day)+' · '+(row?view.columns.slice(1).map((name,i)=>
                name+' '+(i+1===index?amount.format(row[index]):row[i+1]??'Unavailable')).join(' · '):'No recorded data');
        }
        const hasNegative=[...points.values()].some(r=>r[index]<0);
        for(const [level,label] of [['gap','No data'],['zero','Zero'],['low','Low'],['mid','Medium'],['high','High'],...(hasNegative?[['negative','Negative']]:[])]){
            const entry=$('<span>').appendTo(key);
            $('<i aria-hidden="true">').attr('data-level',level).appendTo(entry);
            entry.append(document.createTextNode(label));
        }
        $('<small>').text(peak===0?'All recorded values are zero.':
            'Blue bands show thirds of the full scale, from 0 to '+amount.format(peak)+'.').appendTo(root);
        let selected;
        function select(day,focus){
            const current=month(day);
            if(selected===undefined||current!==month(selected)){
                grid.empty();
                const label=locale.format(date(day));
                caption.text(label);
                grid.attr('aria-label',label);
                back.attr('aria-disabled',String(current===month(start)));
                forward.attr('aria-disabled',String(current===month(end)));
                for(const weekday of ['Mo','Tu','We','Th','Fr','Sa','Su'])$('<span aria-hidden="true">').text(weekday).appendTo(grid);
                const first=day-date(day).getUTCDate()+1;
                const pad=(date(first).getUTCDay()+6)%7;
                for(let i=0;i<pad;i++)$('<span aria-hidden="true">').appendTo(grid);
                for(let d=first;month(d)===current;d++){
                    if(d<start||d>end){$('<span aria-hidden="true">').appendTo(grid);continue;}
                    const value=points.get(d)?.[index];
                    const level=value===undefined?'gap':value<0?'negative':value===0?'zero':
                        value<=peak/3?'low':value<=peak*2/3?'mid':'high';
                    const hint=describe(d);
                    $('<button type="button">').attr({'data-level':level,'data-day':d,'aria-label':hint,title:hint})
                        .text(date(d).getUTCDate()).appendTo(grid)
                        .on('click focus',()=>select(d,false))
                        .on('mouseenter',()=>output.text(hint))
                        .on('mouseleave',()=>output.text(describe(selected)));
                }
            }
            selected=day;
            pane.data('calendarDay',day);
            const position=view.rows.indexOf(points.get(day));
            inspect.prop('disabled',position<0).attr('aria-label',inspect.text()+' · '+iso(day));
            if(position>=0){
                pane.data('trendSelection',position);
                pane.closest('.assist-business-report').find('.assist-spark input').trigger('showTrend',[position]);
            }else pane.removeData('trendSelection');
            grid.find('button').attr({tabindex:-1,'aria-pressed':'false'});
            const active=grid.find('[data-day="'+day+'"]').attr({tabindex:0,'aria-pressed':'true'});
            output.text(describe(day));
            if(focus)active.trigger('focus');
        }
        function step(delta,focus){
            if(delta<0&&month(selected)===month(start)||delta>0&&month(selected)===month(end))return;
            const day=selected-date(selected).getUTCDate()+1;
            const nextMonth=date(day);
            nextMonth.setUTCMonth(nextMonth.getUTCMonth()+1);
            select(delta<0?day-1:+nextMonth/86400000,focus);
        }
        back.on('click',()=>step(-1,false));
        forward.on('click',()=>step(1,false));
        grid.on('keydown','button',event=>{
            if(event.ctrlKey||event.altKey||event.metaKey)return;
            const delta={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7,Home:start-selected,End:end-selected}[event.key];
            if(Number.isInteger(delta)){
                event.preventDefault();
                select(Math.min(end,Math.max(start,selected+delta)),true);
            }else if(['PageUp','PageDown'].includes(event.key)){
                event.preventDefault();
                step(event.key==='PageUp'?-1:1,true);
            }
        });
        root.on('inspectTrend',(_,i)=>select(Date.parse(view.rows[i][0])/86400000,false));
        const prior=pane.data('calendarDay');
        const row=view.rows[pane.data('trendSelection')];
        select(row?Date.parse(row[0])/86400000:prior??end,false);
    }

    function trendTicks({rows,timeAxis}, allowSingle=false) {
        if (!['hour', 'day','week','month'].includes(timeAxis) || rows.length < (allowSingle ? 1 : 2)) return false;
        const ticks = rows.map(([label]) => {
            if(typeof label!=='string')return NaN;
            if(timeAxis==='month')return /^\d{4}-(0[1-9]|1[0-2])$/.test(label)?Number(label.slice(0,4))*12+Number(label.slice(-2)):NaN;
            if (timeAxis === 'hour') return /^(?:[01]\d|2[0-3]):00$/.test(label) ? Number(label.slice(0, 2)) : NaN;
            const date = new Date(label);
            return /^\d{4}-\d{2}-\d{2}$/.test(label) && Number.isFinite(+date) &&
                date.toISOString().startsWith(label) ? (timeAxis==='week' ? Math.floor((+date/86400000+3)/7) : +date/86400000) : NaN;
        });
        if (!ticks.every((tick, i) => Number.isFinite(tick) && (!i || tick > ticks[i-1]))) return false;
        return ticks;
    }
    // Derive the point from that bucket's verified totals. The headline
    // remains the weighted average over the whole reporting window.
    function billAverageTrend(view) {
        const digits=view.currencyDigits;
        const values=[];
        for(const [,amount,count] of view.rows){
            if(!Number.isSafeInteger(count) || count<=0 || !Number.isFinite(amount) ||
                !Number.isInteger(digits) || digits<0 || digits>4)return null;
            const divisor=BigInt(count);
            if(!Number.isSafeInteger(Math.round(amount*10**digits)))return null;
            const minor=BigInt(amount.toFixed(digits).replace('.',''));
            const rounded=(minor+(minor<0n?-1n:1n)*(divisor/2n))/divisor;
            const value=Number(rounded)/10**digits;
            if(BigInt(value.toFixed(digits).replace('.',''))!==rounded)return null;
            values.push(value);
        }
        return values;
    }
    function statTrend(cell,view,column,ticks,average=false) {
        const rows=view.rows;
        if(!ticks || ticks.length<3 || ticks.length>64 ||
            ticks.some((v,i)=>i && v!==ticks[i-1]+1) || rows.some(r=>r.includes('Partial')))return;
        const label=average?'Average bill':view.columns[column];
        const values=average?billAverageTrend(view):rows.map(row=>row[column]);
        if(!values || !values.every(Number.isFinite))return;
        const min=Math.min(0,...values), max=Math.max(0,...values), span=max-min;
        if(!Number.isFinite(span) || !span)return;
        const last=rows.length-1;
        const coords=values.map((value,i)=>[4+112*i/last,4+28*((max-value)/span)]);
        const wrap=$('<div class="assist-spark">').appendTo(cell);
        const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
        $(svg).attr({viewBox:'0 0 120 36','aria-hidden':'true',preserveAspectRatio:'none'}).appendTo(wrap);
        const shape=(tag,attrs)=>$(document.createElementNS(svg.namespaceURI,tag)).attr(attrs).appendTo(svg);
        const zero=4+28*(max/span);
        shape('line',{x1:4,x2:116,y1:zero,y2:zero,stroke:'currentColor',opacity:.35});
        shape('polyline',{points:coords.map(p=>p.join(',')).join(' '),fill:'none',stroke:'currentColor','stroke-width':2,'vector-effect':'non-scaling-stroke'});
        const dot=shape('circle',{r:3,fill:'currentColor'});
        const slider=$('<input type="range" min="0" step="1">').attr({max:last,'aria-label':label+' by '+view.timeAxis}).appendTo(wrap);
        const readout=$('<button type="button" class="assist-metric-row">').appendTo(wrap);
        readout.on('click',()=>cell.closest('.assist-business-report').find('.assist-data-pane')
            .triggerHandler('openMetric',[slider[0].valueAsNumber]));
        const digits=column===view.chartColumn && Number.isInteger(view.currencyDigits) &&
            view.currencyDigits>=0 && view.currencyDigits<=4 ? view.currencyDigits : undefined;
        const fmt=new Intl.NumberFormat(reportLocale(),{minimumFractionDigits:digits,maximumFractionDigits:digits??4});
        function select(i) {
            const value=rows[i][0]+' · '+fmt.format(values[i]);
            readout.text(value).attr('aria-label','View row for '+label+' · '+value);
            slider.val(i).attr('aria-valuetext',value);
            dot.attr({cx:coords[i][0],cy:coords[i][1]});
        }
        function inspect(i) {
            const card=cell.closest('.assist-business-report');
            const pane=card.find('.assist-data-pane');
            pane.data('trendSelection',i);
            const nav=pane.find('.assist-trend-nav, .assist-calendar');
            if(nav.length)nav.triggerHandler('inspectTrend',[i]);
            else {
                card.find('.assist-spark input').trigger('showTrend',[i]);
                if(pane.find('tbody').length)pane.triggerHandler('inspectMetric',[i]);
            }
        }
        slider.on('showTrend',(_,i)=>select(i));
        slider.on('input',function(){inspect(this.valueAsNumber);});
        slider.on('pointermove',function(e){
            if(e.pointerType!=='mouse' || e.buttons)return;
            const rect=this.getBoundingClientRect();
            inspect(Math.max(0,Math.min(last,Math.round(((e.clientX-rect.left)/rect.width*120-4)*last/112))));
        });
        select(last);
    }
    let forecastPanelId=0;
    // consistentForecast verifies the amounts and consecutive months before
    // rendering. Each historical estimate skips a month just as today's does.
    function forecastBasis(pane,view){
        const id='assist-forecast-'+(++forecastPanelId);
        const button=$('<button type="button" class="assist-inline-action assist-forecast-toggle">')
            .attr({'aria-controls':id,'aria-expanded':'false'}).text(i18n.t('lang_show_calculation', 'Show calculation')).appendTo(pane);
        const panel=$('<div class="assist-forecast-basis" hidden>').attr('id',id).appendTo(pane);
        const {rows,projection,currency,currencyDigits:digits}=view;
        const days=month=>new Date(Date.UTC(+month.slice(0,4),+month.slice(-2),0)).getUTCDate();
        const scale=10n**BigInt(digits);
        const money=minor=>currency+' '+String(minor/scale)+(digits?'.'+String(minor%scale).padStart(digits,'0'):'');
        let position;
        function render(i){
            position=i;
            if(panel.prop('hidden'))return;
            panel.empty();
            if(i===null || i<4){
                panel.text(i===null?'The unfinished month is excluded from this forecast.':
                    'Earlier estimate unavailable. This month does not have enough prior sales history.');
                return;
            }
            const future=i===rows.length;
            const month=future?projection.month:rows[i][0];
            const end=future?i:i-1;
            const omitted=future?new Date(Date.UTC(+month.slice(0,4),+month.slice(-2)-2,1)).toISOString().slice(0,7):rows[i-1][0];
            $('<strong>').text((future?'Forecast':'Past estimate')+' · '+month).appendTo(panel);
            let total=0n,span=0;
            for(const [period,actual] of rows.slice(end-3,end)){
                const count=days(period);
                const minor=BigInt(actual.toFixed(digits).replace('.',''));
                total+=minor;
                span+=count;
                const line=$('<div class="assist-basis-line">').appendTo(panel);
                for(const text of [period,count+' days',money(minor)])$('<span>').text(text).appendTo(line);
            }
            $('<p>').text((future?'Unfinished month omitted':'Month skipped for comparison')+' · '+omitted).appendTo(panel);
            $('<div>').text(money(total)+' ÷ '+span+' days × '+days(month)+' days').appendTo(panel);
            $('<output>').text(currency+' '+(future?projection.value:rows[i][3])).appendTo(panel);
            if(future){
                const errors=rows.slice(4).map(([m,actual,,estimate])=>{
                    const delta=BigInt(actual.toFixed(digits).replace('.',''))-BigInt(estimate.replace('.',''));
                    return {m,error:delta<0n?-delta:delta};
                });
                const worst=errors.reduce((a,b)=>b.error>a.error?b:a);
                $('<p>').text(worst.error===0n?'All historical estimates matched recorded sales.':
                    'The range uses the largest past miss of '+money(worst.error)+' in '+worst.m+'.').appendTo(panel);
            }
        }
        button.on('click',()=>{
            const open=panel.prop('hidden');
            panel.prop('hidden',!open);
            button.attr('aria-expanded',String(open)).text(open?'Hide calculation':'Show calculation');
            if(open)render(position);
        });
        return render;
    }

    function overlappingPeriods(pane,view,xColumn,yColumn,format,select) {
        // Group on the recorded numbers. Pixel rounding and display precision
        // can make distinct values look alike without actually matching.
        const groups=new Map();
        view.rows.forEach((row,i)=>{
            const key=JSON.stringify([row[xColumn],row[yColumn]]);
            if(!groups.has(key))groups.set(key,[]);
            groups.get(key).push(i);
        });
        const ties=[...groups.values()].filter(group=>group.length>1);
        if(!ties.length)return;
        const box=$('<label class="assist-overlap">').appendTo(pane);
        $('<span>').text(i18n.t('lang_some_points_overlap_choose_a_period', 'Some points overlap. Choose a period')).appendTo(box);
        const picker=$('<select>').appendTo(box);
        $('<option value="" disabled>').text(i18n.t('lang_select_a_shared_point', 'Select a shared point')).appendTo(picker);
        const tied=new Set();
        for(const group of ties){
            const row=view.rows[group[0]];
            const title=view.columns[yColumn]+' '+format.format(row[yColumn])+' · '+view.columns[xColumn]+' '+row[xColumn];
            const options=$('<optgroup>').attr('label',title).appendTo(picker);
            for(const i of group){
                tied.add(i);
                $('<option>').val(String(i)).text(view.rows[i][0]).appendTo(options);
            }
        }
        picker.on('change',()=>{
            const value=picker.val();
            if(value && tied.has(Number(value)))select(Number(value));
        });
        return i=>picker.val(tied.has(i)?String(i):'');
    }

    function drawTimeSeries(pane, view, index, min, max, ticks, mode, moneyDigits) {
        if (!ticks) return false;
        const {rows, timeAxis, columns} = view;
        const scatter=mode==='scatter', xColumn=view.scatterColumn;
        const xMax=scatter ? Math.max(...rows.map(row=>row[xColumn])) : 0;
        const digits = Number.isInteger(view.currencyDigits) && view.currencyDigits >= 0 && view.currencyDigits <= 4
            ? view.currencyDigits : null;
        const format = new Intl.NumberFormat(reportLocale(), {minimumFractionDigits: digits ?? 0, maximumFractionDigits: digits ?? 4});
        const forecast = view.projection;
        const target = timeAxis==='month' && /^\d{4}-(0[1-9]|1[0-2])$/.test(forecast?.month)
            ? Number(forecast.month.slice(0,4))*12+Number(forecast.month.slice(-2)) : null;
        const projected = target===ticks.at(-1)+2 && [forecast.low,forecast.value,forecast.high].every(n=>Number.isFinite(Number(n))) &&
            +forecast.low>=0 && +forecast.low<=+forecast.value && +forecast.value<=+forecast.high;
        if (projected) {
            // Give the interval room when the series varies little around a high baseline.
            const estimates=rows.slice(4).map(row=>Number(row[3]));
            const floor=Math.min(...rows.map(row=>row[index]),...estimates,+forecast.low);
            const ceiling=Math.max(max,...estimates,+forecast.high);
            const padding=(ceiling-floor || ceiling || 1)*0.12;
            min=Math.max(Math.min(0,floor),floor-padding);
            max=ceiling+padding;
        }
        const last=projected ? rows.length : rows.length-1;
        const plot = $('<div class="assist-trend">').appendTo(pane);
        const scale = $('<div class="assist-trend-scale" aria-hidden="true">').appendTo(plot);
        $('<span>').text(max === min ? '' : format.format(max)).appendTo(scale);
        $('<span>').text(format.format(min)).appendTo(scale);
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        $(svg).attr({viewBox:'0 0 320 136', role:'img', 'aria-label':view.title + ' · ' + columns[index] + (scatter?' vs '+columns[xColumn]:'')}).appendTo(plot);
        function shape(tag, attrs) {
            const node = document.createElementNS(svg.namespaceURI, tag);
            $(node).attr(attrs).appendTo(svg);
            return node;
        }
        const y = value => 128 - 120 * (value - min) / ((max - min) || 1);
        for (const height of new Set([8, 48, 88, 128, ...(min<=0?[y(0)]:[])])) {
            shape('line', {x1:8, x2:312, y1:height, y2:height, stroke:'currentColor',
                opacity:height === y(0) ? 0.55 : 0.22, 'stroke-dasharray':height === y(0) ? 'none' : '3 4'});
        }
        const endTick=projected ? target : ticks.at(-1);
        const points = rows.map((row,i) => {
            const fraction=scatter ? row[xColumn]/xMax : (ticks[i]-ticks[0])/(endTick-ticks[0]);
            return [8 + 304 * fraction, y(row[index])];
        });
        // Partial weeks and months remain inspectable without implying a like-for-like change.
        const hasPeriod=(timeAxis==='week'||timeAxis==='month') && columns[3]==='Period';
        const partial=i=>hasPeriod && rows[i][3]==='Partial';
        let start = 0;
        for (let i = 1; !scatter && i <= ticks.length; i++) {
            if (i < ticks.length && ticks[i] === ticks[i-1]+1 && !partial(i) && !partial(i-1)) continue;
            if (i-start > 1) {
                const series = points.slice(start,i).join(' ');
                if (mode==='area') {
                    // Close each continuous run at zero. Missing dates have no inferred value.
                    shape('polygon', {points:points[start][0]+','+y(0)+' '+series+' '+points[i-1][0]+','+y(0),
                        fill:'currentColor', 'fill-opacity':0.18, 'aria-hidden':'true'});
                }
                shape('polyline', {points:series});
            }
            start = i;
        }
        if(projected){
            // Backtests start after three complete months and a one-month gap.
            const past=rows.slice(4).map((row,i)=>[points[i+4][0],y(Number(row[3]))]);
            shape('polyline',{class:'assist-backtest',points:past.join(' '),'stroke-dasharray':'5 4','aria-hidden':'true'});
        }
        const dots = points.map(([cx,cy],i) => {
            const dot = shape('circle',{cx,cy,r:3});
            if(partial(i))dot.classList.add('assist-partial-period');
            const title = document.createElementNS(svg.namespaceURI,'title');
            title.textContent = rows[i][0] + ' · ' + format.format(rows[i][index]) +
                (hasPeriod?' · '+rows[i][3]:'')+
                (scatter?' · '+columns[xColumn]+' '+rows[i][xColumn]:'');
            dot.append(title);
            return dot;
        });
        let marker;
        if(projected){
            const cy=y(+forecast.value), top=y(+forecast.high), bottom=y(+forecast.low);
            points.push([312,cy]);
            shape('path',{d:'M306 '+top+'h12 M312 '+top+'V'+bottom+' M306 '+bottom+'h12',
                stroke:'currentColor','stroke-width':2,fill:'none'});
            marker=shape('path',{d:'M312 '+(cy-5)+'l5 5 -5 5 -5 -5Z',fill:'#c56a16',stroke:'currentColor'});
            $(svg).attr('aria-label',view.title+' with forecast for '+forecast.month);
        }
        const axis = $('<div class="assist-axis-labels">').appendTo(plot);
        let syncOverlap;
        if(scatter){
            $('<span>').text('0').appendTo(axis);
            $('<strong>').text(columns[xColumn]).appendTo(axis);
            $('<span>').text(xMax.toLocaleString(reportLocale())).appendTo(axis);
            syncOverlap=overlappingPeriods(pane,view,xColumn,index,format,select);
        } else {
            $('<span>').text(rows[0][0]).appendTo(axis);
            $('<span>').text(projected ? forecast.month : rows.at(-1)[0]).appendTo(axis);
        }
        if(projected){
            const key=$('<div class="assist-outlook-key">').appendTo(pane);
            for(const text of ['Actual sales','Past estimate','Forecast'])$('<span>').text(text).appendTo(key);
            $('<small>').text(i18n.t('lang_the_unfinished_month_is_omitted', 'The unfinished month is omitted.')).appendTo(pane);
        }
        if (!scatter && ticks.some((tick,i) => i && tick-ticks[i-1]>1)) {
            $('<small>').text(timeAxis==='week' ? 'Gaps mark omitted weeks.' : timeAxis==='month' ? 'Gaps mark omitted months.' : timeAxis==='day' ? i18n.t('lang_gaps_mark_omitted_days', 'Gaps mark omitted days.') : i18n.t('lang_gaps_mark_omitted_hours', 'Gaps mark omitted hours.')).appendTo(pane);
        }
        const nav = $('<div class="assist-trend-nav">').appendTo(pane);
        function pointButton(label,path) {
            const button=$('<button type="button" class="assist-inline-action">')
                .attr({'aria-label':label,title:label}).appendTo(nav);
            const icon=document.createElementNS(svg.namespaceURI,'svg');
            $(icon).attr({viewBox:'0 0 20 20',width:20,height:20,'aria-hidden':'true',focusable:'false'}).appendTo(button);
            $(document.createElementNS(svg.namespaceURI,'path')).attr({
                d:path,fill:'none',stroke:'currentColor','stroke-width':2,'stroke-linecap':'round','stroke-linejoin':'round'
            }).appendTo(icon);
            return button;
        }
        const prev = pointButton('Previous data point','M12.5 4.5 7 10l5.5 5.5');
        const output = $('<div role="status" aria-atomic="true">').appendTo(nav);
        const next = pointButton('Next data point','M7.5 4.5 13 10l-5.5 5.5');
        // The arrows step through observations. A timeline also reaches omitted
        // periods and lets touch users inspect densely spaced data points.
        const timeline=!scatter && (rows.length>=14 || endTick-ticks[0]>rows.length-1)
            ? $('<input type="range" class="assist-timeline" step="1">').attr({
                min:ticks[0],max:endTick,'aria-label':view.title+' · '+columns[0]
            }).appendTo(plot).on('focus',function(){
                if(this.matches(':focus-visible'))nav[0].scrollIntoView({block:'nearest',behavior:'instant'});
            }).on('input',function(){
                const tick=this.valueAsNumber;
                const i=projected && tick===target ? last : ticks.indexOf(tick);
                if(i<0)selectGap(tick);
                else select(i);
            }) : null;
        function syncTimeline(tick){
            if(!timeline)return;
            const parts=output.children().toArray().map(node=>node.textContent);
            timeline.val(tick).attr('aria-valuetext',parts.length?parts.join(' · '):output.text());
            if(document.activeElement===timeline[0] && timeline[0].matches(':focus-visible'))
                nav[0].scrollIntoView({block:'nearest',behavior:'instant'});
        }
        const basis=projected?forecastBasis(pane,view):null;
        const gapTick=timeAxis==='day'?pane.data('calendarDay'):pane.data('missingTick');
        const gap=!scatter && Number.isInteger(gapTick) && pane.data('trendSelection')===undefined;
        let afterGap=0,current=pane.data('trendSelection') ?? last,guide,missing;
        function selectGap(tick){
            if(missing===tick)return;
            current=null;
            basis?.(null);
            missing=tick;
            guide?.remove();
            if(tick>=ticks[0] && tick<=endTick){
                const x=8+304*(tick-ticks[0])/(endTick-ticks[0]);
                guide=shape('line',{class:'assist-missing-period',x1:x,x2:x,y1:8,y2:128,
                    stroke:'currentColor','stroke-width':1.5,'stroke-dasharray':'4 4','aria-hidden':'true'});
            }
            pane.removeData('trendSelection').data(timeAxis==='day'?'calendarDay':'missingTick',tick);
            afterGap=ticks.filter(t=>t<tick).length;
            dots.forEach(dot=>$(dot).attr('r',3).removeClass('selected'));
            if(marker)$(marker).attr('stroke-width',0.6);
            prev.attr('aria-disabled',afterGap===0);
            next.attr('aria-disabled',afterGap>last);
            const label=timeAxis==='hour'?String(tick).padStart(2,'0')+':00':
                timeAxis==='month'?Math.floor((tick-1)/12)+'-'+String((tick-1)%12+1).padStart(2,'0'):
                new Date((timeAxis==='week'?tick*7-3:tick)*86400000).toISOString().slice(0,10);
            output.text(label+(projected && tick===target-1?' · Unfinished month omitted':' · No recorded data'));
            syncTimeline(tick);
        }
        const neighbor=step=>current===null?afterGap+(step<0?-1:0):current+step;
        function select(i) {
            renderPoint(i);
            syncOverlap?.(current);
            syncTimeline(ticks[current]??target);
        }
        function renderPoint(i) {
            current = Math.max(0,Math.min(i,last));
            basis?.(current);
            guide?.remove();
            missing=undefined;
            pane.data('trendSelection',current);
            pane.closest('.assist-business-report').find('.assist-spark input').trigger('showTrend',[current]);
            const row = rows[current];
            dots.forEach((dot,n) => $(dot).attr('r',n===current ? 6 : 3).toggleClass('selected',n===current));
            output.empty();
            prev.attr('aria-disabled',current===0);
            next.attr('aria-disabled',current===last);
            if(marker) $(marker).attr('stroke-width',current===last?2:0.6);
            if(projected && current===last){
                $('<span>').text(forecast.month+' forecast').appendTo(output);
                $('<strong>').text(format.format(+forecast.value)).appendTo(output);
                $('<span>').text('Historical error range '+format.format(+forecast.low)+' to '+format.format(+forecast.high)).appendTo(output);
                return;
            }
            $('<span>').text(row[0]).appendTo(output);
            $('<strong>').text(format.format(row[index])).appendTo(output);
            if(projected){
                $('<span>').text(row[2]===1?'1 bill':row[2]+' bills').appendTo(output);
                if(current<4){
                    $('<span>').text(i18n.t('lang_earlier_estimate_unavailable', 'Earlier estimate unavailable')).appendTo(output);
                    return;
                }
                const units=s=>BigInt(s.replace('.',''));
                const difference=units(row[1].toFixed(digits))-units(row[3]);
                const error=Number(difference<0n?-difference:difference)/10**digits;
                $('<span>').text('Past estimate · '+format.format(Number(row[3]))).appendTo(output);
                $('<span>').text(error===0?'Matched estimate':format.format(error)+(difference>0n?' above estimate':' below estimate')).appendTo(output);
                return;
            }
            for (let k=1; k<columns.length; k++) {
                if(k===index)continue;
                const reading=moneyDigits!=null && (k===1 || k===3)
                    ? row[k].toFixed(moneyDigits) : row[k];
                $('<span>').text(columns[k]+' · '+(reading ?? 'Unavailable')).appendTo(output);
            }
        }
        nav.on('inspectTrend',(_,i)=>select(i));
        prev.on('click',()=>{if(neighbor(-1)>=0)select(neighbor(-1));});
        next.on('click',()=>{if(neighbor(1)<=last)select(neighbor(1));});
        nav.on('keydown',e=>{
            const moves = {ArrowLeft:neighbor(-1),ArrowRight:neighbor(1),Home:0,End:last};
            if (!Object.prototype.hasOwnProperty.call(moves,e.key)) return;
            e.preventDefault();
            if(moves[e.key]>=0 && moves[e.key]<=last)select(moves[e.key]);
        });
        function inspectPoint(e){
            const point = new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse());
            // Map the pointer to the time axis before looking up an observation.
            // A gap must never borrow its neighbour's amount or bill count.
            if(!scatter){
                const ratio=Math.max(0,Math.min(1,(point.x-8)/304));
                const tick=Math.round(ticks[0]+ratio*(endTick-ticks[0]));
                if(!ticks.includes(tick) && !(projected && tick===target)){
                    selectGap(tick);
                    return;
                }
            }
            const distance=([x,y])=>(x-point.x)**2+(scatter?(y-point.y)**2:0);
            const nearest=points.reduce((best,p,i)=>distance(p)<distance(points[best]) ? i : best,current??0);
            if(current!==nearest)select(nearest);
        }
        svg.addEventListener('click',inspectPoint);
        svg.addEventListener('pointermove',e=>{if(e.pointerType==='mouse' && (e.movementX || e.movementY))inspectPoint(e);});
        if(gap)selectGap(gapTick);
        else select(current);
        return true;
    }
    const checkoutDays=['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
    const checkoutColumns=['Local hour','Weekday','Checkouts'];
    function validHourlyMatrix(view) {
        const totals=view.rows.map(row=>row[1]);
        const total=totals.reduce((sum,value)=>sum+value,0);
        if(view.chartColumn!==1 || !Number.isSafeInteger(total) || !totals.every(n=>Number.isSafeInteger(n)&&n>0))return false;
        const peak=Math.max(...totals);
        const times=view.rows.filter(row=>row[1]===peak).map(row=>row[0]).join(', ');
        if(view.stats && (view.stats[0]?.[1]!==total || view.stats[1]?.[1]!==peak ||
            (view.stats[2] && view.stats[2][1]!==times)))return false;
        return Array.isArray(view.weekdayCounts) && view.rows.length>0 && view.rows.length<=24 &&
            view.weekdayCounts.length===view.rows.length && view.weekdayCounts.every((days,i)=>
                Array.isArray(days) && days.length===7 && days.every(n=>n===null || (Number.isSafeInteger(n) && n>0)) &&
                /^(?:[01]\d|2[0-3]):00$/.test(view.rows[i][0]) &&
                (!i || view.rows[i-1][0]<view.rows[i][0]) &&
                days.reduce((sum,n)=>sum+(n||0),0)===view.rows[i][1]);
    }
    function checkoutDetails(view){
        return view.weekdayCounts.flatMap((counts,i)=>counts.flatMap((n,d)=>
            n===null?[]:[[view.rows[i][0],checkoutDays[d],n]]));
    }
    function drawCheckoutDetails(pane,view){
        pane.attr({role:'region',tabindex:0,'aria-label':view.title+' by weekday'});
        const table=$('<table class="assist-hour-details">').attr('aria-label','Recorded checkouts by local hour and weekday').appendTo(pane);
        const head=$('<tr>').appendTo($('<thead>').appendTo(table));
        for(const name of checkoutColumns)$('<th scope="col">').text(name).appendTo(head);
        const body=$('<tbody>').appendTo(table);
        for(const values of checkoutDetails(view)){
            const row=$('<tr>').appendTo(body);
            for(const value of values)$('<td>').text(value).appendTo(row);
        }
    }
    function drawHourlyMatrix(pane,view) {
        const days=checkoutDays;
        const peak=Math.max(...view.weekdayCounts.flat());
        const area=$('<div class="assist-hour-map">').appendTo(pane);
        let selection='Select a count to see the weekday and hour.';
        const status=$('<div role="status">').text(selection).appendTo(area);
        const scroll=$('<div class="assist-hour-scroll">').appendTo(area);
        const grid=$('<table>').attr('aria-label','Checkouts by weekday and local hour').appendTo(scroll);
        const header=$('<tr>').appendTo($('<thead>').appendTo(grid));
        $('<th scope="col"><lang class="lang_hour">Hour</lang></th>').appendTo(header);
        for(const day of days) $('<th scope="col">').attr('aria-label',day).text(day.slice(0,2)).appendTo(header);
        const body=$('<tbody>').appendTo(grid);
        view.weekdayCounts.forEach((counts,i)=>{
            const hour=view.rows[i][0];
            const row=$('<tr>').appendTo(body);
            $('<th scope="row">').text(hour).appendTo(row);
            counts.forEach((count,d)=>{
                const cell=$('<td>').appendTo(row);
                if(count===null) {cell.text('–');return;}
                const text=days[d]+' · '+hour+' · '+count+(count===1?' checkout':' checkouts');
                $('<button type="button">').text(count>99?'•':count).attr({'aria-label':text,title:text,'data-level':Math.ceil(count/peak*4)})
                    .on('focus click',function(){
                        grid.find('button[tabindex="0"]').attr('tabindex',-1);
                        $(this).attr('tabindex',0);
                        selection=text;
                        status.text(selection);
                    }).on('pointermove',e=>{
                        if(e.pointerType==='mouse' && status.text()!==text)status.text(text);
                    }).on('pointerleave',()=>status.text(selection)).appendTo(cell);
            });
        });
        const buttons=grid.find('button').attr('tabindex',-1);
        buttons.first().attr('tabindex',0);
        buttons.on('keydown',function(event){
            if(event.ctrlKey||event.altKey||event.metaKey)return;
            const index=buttons.index(this);
            const positions={Home:0,End:buttons.length-1,ArrowRight:index+1,ArrowLeft:index-1};
            if(event.key==='ArrowDown'||event.key==='ArrowUp'){
                event.preventDefault();
                const step=event.key==='ArrowDown'?1:-1;
                const column=this.parentElement.cellIndex;
                for(let n=index+step;n>=0 && n<buttons.length;n+=step){
                    if(buttons[n].parentElement.cellIndex===column){
                        buttons[n].focus();
                        break;
                    }
                }
            }else if(Object.prototype.hasOwnProperty.call(positions,event.key)){
                event.preventDefault();
                buttons.eq(Math.max(0,Math.min(buttons.length-1,positions[event.key]))).trigger('focus');
            }
        });
        $('<small>').text('Darker cells mean more checkouts. A dash means no recorded checkouts.'+
            (peak>99?' Select a dot for the exact count above 99.':'')).appendTo(area);
    }
    // A pair belongs to one verified currency series. Retain source indices
    // across redraws so ties and paginated tables open the exact observation.
    function comparisonRows(view,series,ranking) {
        const {rows,currencyDigits:digits}=view;
        if(!series && !(ranking && view.ranking.count===rows.length && !view.warning))return;
        if(view.chartColumn!==1 || view.currencyColumn!==1 || rows.length<2 ||
           !Number.isInteger(digits) || digits<0 || digits>4 ||
           new Set(rows.map(r=>r[0])).size!==rows.length)return;
        const scale=10**digits;
        const amounts=rows.map(r=>Math.round(r[1]*scale));
        if(amounts.some((n,i)=>!Number.isSafeInteger(n) || n<0 || n/scale!==rows[i][1]))return;
        return amounts.map(n=>BigInt(n));
    }
    function drawPair(pane,view,amounts,pair,openRow) {
        const title=view.columns[1],digits=view.currencyDigits;
        const box=$('<div class="assist-pair">').appendTo(pane);
        const fmt=new Intl.NumberFormat(reportLocale(),{minimumFractionDigits:digits,maximumFractionDigits:digits});
        const money=n=>fmt.format(Number(n)/10**digits);
        const labels=['A','B'];
        const fields=labels.map((letter,side)=>{
            const line=$('<div class="assist-pair-line">').appendTo(box);
            const label=$('<label>').appendTo(line);
            $('<span>').text(letter).appendTo(label);
            const picker=$('<select>').attr('aria-label',view.columns[0]+' '+letter).appendTo(label);
            view.rows.forEach(([name],i)=>$('<option>').val(i).text(name).appendTo(picker));
            const source=$('<button type="button" class="assist-inline-action assist-pair-source">')
                .appendTo(line).on('click',()=>openRow(pair[side]));
            picker.on('change',function(){
                const i=Number(this.value);
                if(Number.isInteger(i) && i>=0 && i<amounts.length && i!==pair[1-side])pair[side]=i;
                refresh();
            });
            return {picker,source};
        });
        const result=$('<div class="assist-pair-result" role="status" aria-atomic="true">').appendTo(box);
        $('<button type="button" class="assist-inline-action assist-pair-swap">')
            .text('A ⇄ B').attr('aria-label','Swap A and B').appendTo(box)
            .on('click',()=>{pair.reverse();refresh();});
        function refresh(){
            fields.forEach(({picker,source},side)=>{
                const i=pair[side];
                picker.val(i).children().prop('disabled',false).eq(pair[1-side]).prop('disabled',true);
                const value=money(amounts[i]);
                source.text(value+' ›').attr('aria-label',i18n.t('lang_view_in_table','View in table')+' · '+view.rows[i][0]+' · '+value);
            });
            const [a,b]=pair.map(i=>amounts[i]);
            const delta=b-a,sign=delta>0n?'+':delta<0n?'−':'';
            const absolute=delta<0n?-delta:delta;
            result.empty();
            if(view.ranking)pair.forEach((index,side)=>{
                $('<div class="assist-pair-name">').text(labels[side]+' · '+view.rows[index][0]).appendTo(result);
            });
            $('<span>').text(title+' · B − A').appendTo(result);
            $('<strong>').text(sign+money(absolute)).appendTo(result);
            if(a){
                const pct=(absolute*10000n+a/2n)/a;
                $('<span>').text((pct?sign:'')+String(pct/100n)+'.'+String(pct%100n).padStart(2,'0')+'%').appendTo(result);
            }
        }
        refresh();
    }
    function rankedShares(view,views,index) {
        const meta=view.ranking, digits=view.currencyDigits;
        if(meta?.start!==0 || !Number.isSafeInteger(meta.count) || meta.count<2 ||
           !Number.isInteger(digits) || digits<0 || digits>6 || !Number.isFinite(meta.total) || meta.total<=0)return;
        const scale=10**digits;
        const minor=value=>Math.round(value*scale);
        const total=minor(meta.total);
        if(!Number.isSafeInteger(total) || total<=0 || total/scale!==meta.total)return;
        const rows=[];
        let amount=0, previous=Infinity, cutoff=0;
        for(const part of views){
            if(!part?.ranking || part.currency!==view.currency)continue;
            if(part.ranking.start!==rows.length || part.ranking.total!==meta.total || part.ranking.count!==meta.count ||
               part.currencyDigits!==digits || part.chartColumn!==index || !Array.isArray(part.rows) || !part.rows.length ||
               part.rows.length>500 || !Array.isArray(part.columns) || part.columns.length!==view.columns.length ||
               !part.columns.every((label,i)=>label===view.columns[i]))return;
            for(const row of part.rows){
                if(!Array.isArray(row) || row.length!==view.columns.length || typeof row[0]!=='string' ||
                   !Number.isFinite(row[index]) || row[index]<0 || row[index]>previous)return;
                const value=minor(row[index]);
                if(!Number.isSafeInteger(value) || value/scale!==row[index])return;
                previous=row[index];
                amount+=value;
                if(amount>total)return;
                rows.push({name:row[0],value,amount});
                if(!cutoff && amount>=total-Math.floor(total/5))cutoff=rows.length;
            }
        }
        if(rows.length!==meta.count || amount!==total)return;
        const points=rows.slice(0,10);
        if(rows.length>10)points.push({name:'Remaining '+(rows.length-10),value:total-points[9].amount,amount:total,tail:true});
        return {points,total,cutoff,scale};
    }
    function drawPareto(pane,view,{points,total,cutoff,scale}){
        const area=$('<section class="assist-pareto" aria-label="Sales concentration" data-t-aria-label="lang_sales_concentration">').appendTo(pane);
        $('<strong>').text('Top '+cutoff+' of '+view.ranking.count+' categories reach 80% of sales').appendTo(area);
        $('<small>').text('Ranked by sales · Bars show share, line shows cumulative share').appendTo(area);
        const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
        $(svg).attr({viewBox:'0 0 320 158','aria-hidden':'true'}).appendTo(area);
        function mark(tag,attrs){
            const node=document.createElementNS(svg.namespaceURI,tag);
            $(node).attr(attrs).appendTo(svg);
            return node;
        }
        for(const pct of [0,40,80,100]){
            const y=134-pct*1.2;
            mark('line',{x1:36,x2:318,y1:y,y2:y,stroke:'currentColor',opacity:pct===80 ? .65 : .16,'stroke-dasharray':pct===80?'4 3':'none'});
            mark('text',{x:32,y:y+4,'text-anchor':'end',fill:'currentColor'}).textContent=pct+'%';
        }
        const width=282/points.length;
        const coords=points.map((p,i)=>[36+(i+.5)*width,134-120*p.amount/total]);
        const list=$('<div class="assist-ranks">').appendTo(area);
        $('<small>').text('Category · '+view.currency+' / cumulative share').insertBefore(list);
        const detail=$('<output aria-live="polite">').insertBefore(list);
        const bars=[];
        points.forEach((p,i)=>{
            const [x]=coords[i],h=120*p.value/total;
            const rank=p.tail?'Rest':String(i+1);
            bars.push(mark('rect',{x:x-width*.32,y:134-h,width:width*.64,height:h,rx:2,fill:'#528fe8'}));
            mark('text',{x,y:150,'text-anchor':'middle',fill:'currentColor'}).textContent=rank;
            const button=$('<button type="button">').appendTo(list);
            $('<span>').text((p.tail?'':rank+'. ')+p.name).appendTo(button);
            $('<b>').text((p.value/scale).toFixed(view.currencyDigits)).appendTo(button);
            $('<span>').text((100*p.amount/total).toFixed(2)+'%').appendTo(button);
            button.on('focus pointermove click inspectPoint',event=>{
                if(event.type==='pointermove' && !chartHover(event))return;
                pane.data('sourceRow',p.tail || i>=view.rows.length ? null : i);
                list.children().removeClass('selected');
                button.addClass('selected');
                detail.text(p.name+' · '+(100*p.value/total).toFixed(2)+'% of sales');
                bars.forEach((bar,j)=>bar.setAttribute('fill',j===i?'#2054b1':'#528fe8'));
            });
            $(bars[i]).on('click',()=>button.trigger('focus'));
        });
        list.children().first().trigger('inspectPoint');
        mark('polyline',{points:coords.map(p=>p.join(',')).join(' '),fill:'none',stroke:'#109579','stroke-width':2.5});
        for(const [cx,cy] of coords)mark('circle',{cx,cy,r:3.5,fill:'#109579',stroke:'white'});
    }
    // The two columns share a scale, including the zero baseline for losses.
    function drawGrouped(pane,view) {
        const series=view.groupColumns;
        const amounts=view.rows.flatMap(row=>series.map(k=>row[k]));
        const min=Math.min(0,...amounts),max=Math.max(0,...amounts);
        const span=max-min||1,zero=-min/span*100;
        const fmt=new Intl.NumberFormat(reportLocale(),{minimumFractionDigits:view.currencyDigits,maximumFractionDigits:view.currencyDigits});
        const host=$('<div class="assist-grouped">').appendTo(pane);
        const key=$('<div class="assist-group-key">').appendTo(host);
        series.forEach(k=>$('<span>').text(view.columns[k]).appendTo(key));
        $('<strong>').text(view.currency).appendTo(key);
        const buttons=[];
        const status=$('<div class="assist-group-status" role="status" aria-atomic="true">');
        function choose(i){
            pane.data('groupSelection',i).data('sourceRow',i);
            buttons.forEach((button,n)=>button.attr('aria-pressed',i===n));
            const row=view.rows[i];
            const delta=row[series[1]]-row[series[0]];
            const impact=view.layout==='profitReconciliation' && Number.isFinite(row[3]) && row[3]!==0 &&
                i<view.rows.length-1 ? ' · Profit '+(row[3]>0?'+':'−')+fmt.format(Math.abs(row[3])) : '';
            status.text(row[0]+' · '+(delta===0?'Unchanged':(delta>0?'Up ':'Down ')+fmt.format(Math.abs(delta)))+' '+view.currency+impact);
        }
        view.rows.forEach((row,i)=>{
            const button=$('<button type="button">').appendTo(host);
            buttons.push(button);
            $('<strong>').text(row[0]).appendTo(button);
            series.forEach(k=>{
                const value=row[k], label=view.columns[k]+' · '+fmt.format(value)+' '+view.currency;
                const line=$('<span class="assist-group-line">').attr('title',label).appendTo(button);
                const track=$('<span class="assist-group-track" aria-hidden="true">').appendTo(line);
                $('<b>').css('left',zero+'%').appendTo(track);
                $('<i>').css({left:(Math.min(value,0)-min)/span*100+'%',width:Math.abs(value)/span*100+'%'}).appendTo(track);
                $('<span>').text(fmt.format(value)).appendTo(line);
            });
            button.attr('aria-label',row[0]+', '+series.map(k=>view.columns[k]+' '+fmt.format(row[k])+' '+view.currency).join(', '));
            button.on('focus',()=>choose(i)).on('click',()=>{button[0].focus({preventScroll:true});choose(i);}).on('pointermove',e=>{
                if(chartHover(e))choose(i);
            }).on('keydown',e=>{
                const next={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:view.rows.length-1}[e.key];
                if(typeof next!=='number')return;
                e.preventDefault();
                if(buttons[next]){buttons[next][0].focus();choose(next);}
            });
        });
        status.appendTo(host);
        choose(pane.data('groupSelection')??0);
    }
    function conversionRate(count,total){
      // The cohort limit is 5,000. Use hundredths when tenths would imply none or all.
      const tenths=Math.round(count*1000/total);
      if(count>0 && count<total && (tenths===0 || tenths===1000))
        return (Math.round(count*10000/total)/100).toFixed(2)+'%';
      return (tenths/10).toFixed(1)+'%';
    }
    function consistentQuoteFunnel(reply){
        if(reply.intent!=='quote_funnel')return true;
        const view=reply.presentation;
        if(view==null)return !reply.presentations?.length;
        const {rows,stats,columns}=view;
        if(view.version!==1 || view.layout!=='funnel' || view.chartColumn!==1 || reply.presentations!=null ||
            view.title!=='Quote conversion' || view.currencyDigits!=null || view.percentageColumn!=null ||
            !Array.isArray(columns) || columns.length!==3 ||
            !['Stage','Quotes','Share of quotes'].every((label,i)=>columns[i]===label) ||
            !Array.isArray(rows) || rows.length!==4 || !Array.isArray(stats) || stats.length!==2)return false;
        const count=rows[0]?.[1];
        if(!Number.isInteger(count) || count<1 || count>5000)return false;
        // V1 identifies stages by their fixed API labels. Equal counts cannot
        // distinguish two swapped stages, so check meaning before rendering.
        const stages=['Quotes created','Invoiced or sold','Sales posted','Paid in full'];
        for(const [i,row] of rows.entries()){
            if(!Array.isArray(row) || row.length!==3 || row[0]!==stages[i] ||
                !Number.isInteger(row[1]) || row[1]<0 || (i && row[1]>rows[i-1][1]) ||
                row[2]!==conversionRate(row[1],count))return false;
        }
        return stats.every((pair,i)=>Array.isArray(pair) && pair.length===2 &&
            pair[0]===['Quote to sale','Quote to paid'][i] && pair[1]===rows[i+2][2]);
    }

    function drawFunnel(pane,view,index) {
        const {rows}=view;
        const list=$('<div class="assist-funnel" role="group">').attr('aria-label',view.title).appendTo(pane);
        const description=$('<p class="assist-funnel-note" role="status" aria-atomic="true">').appendTo(pane);
        const buttons=[];
        function inspect(i) {
            pane.data('funnelSelection',i).data('sourceRow',i);
            buttons.forEach((button,n)=>button.attr('aria-pressed',n===i));
            const n=rows[i][index],base=rows[i ? i-1 : 0][index];
            description.text(i===0 ? rows[0][0]+' · '+n+' in the selected period.' :
                rows[i][0]+' · '+(base ? n+' of '+base+' from the previous stage ('+conversionRate(n,base)+').'
                                      : 'No records in the previous stage.'));
        }
        rows.forEach((row,i)=>{
            const ratio=row[index]/rows[0][index];
            const button=$('<button type="button">').appendTo(list);
            $('<span>').text(row[0]).appendTo(button);
            $('<strong>').text(row[index].toLocaleString(reportLocale())).appendTo(button);
            $('<small>').text(conversionRate(row[index],rows[0][index])).appendTo(button);
            const track=$('<span class="assist-funnel-track" aria-hidden="true">').appendTo(button);
            $('<i>').css('width',ratio*100+'%').appendTo(track);
            buttons.push(button);
            button.on('focus click',()=>inspect(i)).on('pointermove',e=>{
                if(chartHover(e))inspect(i);
            }).on('keydown',e=>{
                const n={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:rows.length-1}[e.key];
                if(typeof n!=='number')return;
                e.preventDefault();
                if(buttons[n]){buttons[n][0].focus();inspect(n);}
            });
        });
        inspect(pane.data('funnelSelection')??0);
    }
    function stackedDistribution(pane,view,index,moneyCell) {
        const total=view.rows.reduce((s,r)=>s+r[index],0);
        const colors=['#2463ae','#078278','#ae6a11','#b44f36','#8d345a','#687488'];
        const bar=$('<div class="assist-stack" aria-hidden="true">').appendTo(pane);
        const list=$('<div class="assist-stack-list" role="group">').attr('aria-label',view.title).appendTo(pane);
        const status=$('<div class="assist-stack-status" role="status" aria-atomic="true">').appendTo(pane);
        const segments=[],buttons=[];
        function inspect(n){
            pane.data('stackSelection',n);
            segments.forEach((s,i)=>s.toggleClass('is-selected',i===n));
            buttons.forEach((b,i)=>b.attr('aria-pressed',i===n));
            const row=view.rows[n];
            status.text([row[0],...view.columns.slice(1).map((name,j)=>name+' · '+(moneyCell(row[j+1],j+1)??row[j+1]))].join('  /  '));
        }
        view.rows.forEach((row,i)=>{
            const ratio=row[index]/total;
            const rounded=(ratio*100).toFixed(1);
            const percent=ratio>0 && ratio<.001?'<0.1%':
                rounded==='100.0' && view.rows.some((r,j)=>j!==i && r[index]>0)?'>99.9%':rounded+'%';
            const value=moneyCell(row[index],index)??row[index];
            const segment=$('<span>').css({width:ratio*100+'%',backgroundColor:colors[i]})
                .attr('title',row[0]+' · '+value+' · '+percent).appendTo(bar);
            const button=$('<button type="button">').appendTo(list);
            $('<i aria-hidden="true">').css('background-color',colors[i]).appendTo(button);
            $('<span>').text(row[0]).appendTo(button);
            $('<strong>').text(value).appendTo(button);
            $('<small>').text(percent).appendTo(button);
            segments.push(segment);
            buttons.push(button);
            button.add(segment).on('focus click',()=>inspect(i)).on('pointermove',e=>{
                if(chartHover(e))inspect(i);
            });
            button.on('keydown',e=>{
                const to={ArrowUp:i-1,ArrowDown:i+1,Home:0,End:view.rows.length-1}[e.key];
                if(typeof to!=='number')return;
                e.preventDefault();
                const n=Math.min(view.rows.length-1,Math.max(0,to));
                buttons[n][0].focus();
                inspect(n);
            });
        });
        inspect(pane.data('stackSelection')??view.rows.findIndex(row=>row[index]>0));
    }
    // A region-specific page language takes priority over workstation defaults.
    // A generic "en" leaves the user's regional digit grouping intact.
    function reportLocale() {
        const language=document.documentElement.lang;
        if(!language?.includes('-'))return undefined;
        try{return Intl.NumberFormat.supportedLocalesOf(language)[0];}catch{return undefined;}
    }
    function reportPeriod(scope) {
        if (!scope?.timezone || typeof scope.from!=='string' || typeof scope.to!=='string') return '';
        const start = new Date(scope.from), end = new Date(scope.to);
        if (!(start<=end)) return '';
        try {
            const dates = new Intl.DateTimeFormat(undefined,{
                timeZone:scope.timezone, day:'numeric', month:'short', year:'numeric'
            });
            const first=dates.format(start), last=dates.format(end);
            return first===last ? first : first+' – '+last;
        } catch { return ''; }
    }
    // Use payment amounts for geometry. Rounded percentages may sum to
    // 99.99 or conceal a small tender, or add to 100 with swapped labels.
    function compositionWeights(view) {
        const {rows,chartColumn:index,percentageColumn,currencyColumn}=view;
        if (!Number.isInteger(index) || index<1 || (percentageColumn!=null && percentageColumn!==index) ||
            rows.some(r=>typeof r[0]!=='string'||!r[0].trim()||!Number.isFinite(r[index])||r[index]<0||r[index]>100)) return null;
        if (index===1 && view.columns.length===2 && currencyColumn==null) {
            const shares=rows.map(r=>r[1]);
            return Math.abs(shares.reduce((a,b)=>a+b,0)-100)<=0.05 ? shares : null;
        }
        // Earlier three-column reports omitted the currency metadata.
        if (index!==2 || (currencyColumn!=null && currencyColumn!==1)) return null;
        const digits=view.currencyDigits ?? 4;
        if (!Number.isInteger(digits)||digits<0||digits>4) return null;
        const unit=10**digits;
        const weights=[];
        let total=0;
        for(const row of rows){
            const v=row[1];
            if(!/^\d+(?:\.\d+)?$/.test(String(v)))return null;
            const minor=Math.round(Number(v)*unit);
            if(!Number.isSafeInteger(minor)||minor/unit!==Number(v))return null;
            weights.push(minor);
            total+=minor;
        }
        if(!Number.isSafeInteger(total)||!total)return null;
        return weights.every((n,i)=>Math.abs(n/total*100-rows[i][index])<=0.00500001)?weights:null;
    }
    let reportSequence=0;
    // A comparison bar always uses the largest sale in its own currency,
    // even after a search or page change. Never convert or combine currencies.
    function customerComparison(view,toolbar){
        if(!toolbar || view.columns[5]!=='Pattern')return;
        const entries=[];
        for(const row of view.rows){
            const [name,code,prior,current,change,pattern]=row;
            if(typeof name!=='string'||typeof code!=='string'||typeof pattern!=='string'||
                ![prior,current,change].every(s=>typeof s==='string'&&/^-?\d{1,18}(?:\.\d{1,4})?$/.test(s)))return;
            const units=value=>{
                const [whole,part='']=value.split('.');
                return BigInt(whole+part.padEnd(4,'0'));
            };
            const before=units(prior),after=units(current);
            if(before<0n||after<0n||after-before!==units(change))return;
            entries.push({code,before,after,pattern,digits:(prior.split('.')[1]||'').length});
        }
        const filters=[];
        for(const [key,label] of [['pattern','All patterns'],['code','All currencies']]){
            const values=new Set(entries.map(e=>e[key]));
            if(values.size<2)continue;
            const select=$('<select class="assist-delivery-state">').attr({'aria-label':key==='code'?'Filter by currency':'Filter by spending pattern','data-trend':key}).appendTo(toolbar);
            $('<option value="">').text(label).appendTo(select);
            for(const value of values)$('<option>').val(value).text(value).appendTo(select);
            select.on('change',()=>toolbar.find('input').trigger('input'));
            filters.push({key,select});
        }
        const summary=$('<div class="assist-comparison" role="status" aria-atomic="true">').insertAfter(toolbar);
        return {
            includes:i=>filters.every(({key,select})=>!select.val()||entries[i][key]===select.val()),
            update(indices){
                summary.empty();
                if(!indices.length){
                    $('<p>').text(i18n.t('lang_no_matches_clear_the_search_or_change_a_fi', 'No matches. Clear the search or change a filter.')).appendTo(summary);
                    return;
                }
                const totals=new Map();
                for(const i of indices){
                    const e=entries[i],sum=totals.get(e.code)||{before:0n,after:0n,digits:0};
                    sum.before+=e.before;sum.after+=e.after;
                    sum.digits=Math.max(e.digits,sum.digits);
                    totals.set(e.code,sum);
                }
                for(const [code,{before,after,digits}] of totals){
                    const block=$('<section>').appendTo(summary);
                    const peak=before>after?before:after;
                    const format=n=>{
                        const raw=String(n<0n?-n:n).padStart(5,'0');
                        return (n<0n?'-':'')+raw.slice(0,-4).replace(/\B(?=(\d{3})+(?!\d))/g,',')+
                            (digits?'.'+raw.slice(-4).slice(0,digits):'');
                    };
                    $('<strong>').text(code+' · Change '+format(after-before)).appendTo(block);
                    for(const [label,n] of [['Previous',before],['Current',after]]){
                        const line=$('<div>').appendTo(block);
                        $('<span>').text(label).appendTo(line);
                        $('<b>').text(format(n)).appendTo(line);
                        const track=$('<span aria-hidden="true" class="assist-sales-track">').appendTo(line);
                        $('<span>').css('width',(peak?Number(n*10000n/peak)/100:0)+'%').appendTo(track);
                    }
                }
                $('<small>').text(i18n.t('lang_matching_rows_across_all_pages_each_curren', 'Matching rows across all pages. Each currency has its own scale.')).appendTo(summary);
            },
            bar(){}
        };
    }

    function customerSalesView(view, intent, toolbar) {
        if(['customer_decline','customer_retention','customer_spending_segments'].includes(intent))return customerComparison(view,toolbar);
        if (!toolbar || !['customer_ranking','customer_breakdown'].includes(intent)) return;
        const column=view.columns.length-2;
        if(view.columns[column]!=='Sales'||view.columns[column+1]!=='Bills')return;
        const groups=new Map(), entries=[];
        for(const row of view.rows){
            const value=typeof row[column]==='string' && /^([A-Z]{3}) (\d+)(?:\.(\d{1,4}))?$/.exec(row[column]);
            const bills=row[column+1];
            if(!value || !Number.isSafeInteger(bills) || bills<1)return;
            const [,code,units,part='']=value, minor=Number(units+part);
            const group=groups.get(code)||{digits:part.length,peak:0,total:0,bills:0};
            if(group.digits!==part.length || !Number.isSafeInteger(group.total+minor) || !Number.isSafeInteger(group.bills+bills))return;
            group.peak=Math.max(group.peak,minor);
            group.total+=minor;
            group.bills+=bills;
            groups.set(code,group);
            entries.push({code,minor,bills});
        }
        let selected='';
        if(groups.size>1){
            const options=$('<div class="assist-currency-filter assist-display-options" role="group" aria-label="Filter by currency" data-t-aria-label="lang_filter_by_currency">').insertBefore(toolbar);
            for(const code of ['',...groups.keys()]){
                $('<button type="button">').text(code||'All currencies').attr('aria-pressed',String(!code)).appendTo(options).on('click',function(){
                    selected=code;
                    options.children().attr('aria-pressed','false');
                    $(this).attr('aria-pressed','true');
                    toolbar.find('input').trigger('input');
                });
            }
        }
        const summary=$('<div class="assist-sales-summary" aria-live="polite" aria-atomic="true">').insertAfter(toolbar);
        return {
            includes:i=>!selected || entries[i].code===selected,
            update(indices){
                summary.empty();
                if(!indices.length){
                    $('<span>').text(i18n.t('lang_no_matching_customers_clear_search_or_chan', 'No matching customers. Clear search or change the filter.')).appendTo(summary);
                    return;
                }
                const sums=new Map();
                for(const i of indices){
                    const {code,minor,bills}=entries[i];
                    const sum=sums.get(code)||{minor:0,bills:0};
                    sum.minor+=minor;sum.bills+=bills;
                    sums.set(code,sum);
                }
                for(const [code,sum] of sums){
                    const {digits}=groups.get(code);
                    const raw=String(sum.minor).padStart(digits+1,'0');
                    const integer=digits?raw.slice(0,-digits):raw;
                    const money=integer.replace(/\B(?=(\d{3})+(?!\d))/g,',')+(digits?'.'+raw.slice(-digits):'');
                    const line=$('<div>').appendTo(summary);
                    $('<strong>').text(code+' '+money).appendTo(line);
                    $('<span>').text(sum.bills+(sum.bills===1?' bill':' bills')).appendTo(line);
                }
                $('<small>').text(i18n.t('lang_totals_for_matching_rows_across_all_pages', 'Totals for matching rows across all pages. Bars compare sales within each currency.')).appendTo(summary);
            },
            bar(cell,i,col){
                if(col!==column)return;
                const {minor,code}=entries[i],peak=groups.get(code).peak;
                if(!peak)return;
                const track=$('<span class="assist-sales-track" aria-hidden="true">').appendTo(cell);
                $('<span>').css('width',(100*minor/peak)+'%').appendTo(track);
            }
        };
    }
    // Only these two outlet reports have a server-authorized item editor.
    // Keep the row-to-record mapping intact before rendering links or exports.
    const nameReports=new Set(['catalog_name_review','duplicate_products']);
    const nameFields=new Set(['version','title','columns','itemIds','itemEditor','rows','note']);
    const nameEnvelope=new Set(['intent','source','link','answer','presentation','catalog_branch',
        'conversation_id','exchange_id','feedback_state','suggestions','citations','cloud_offer']);
    function validNameReport(reply){
        if(!nameReports.has(reply.intent))return true;
        const view=reply.presentation;
        if(!Object.keys(reply).every(key=>nameEnvelope.has(key)) ||
            typeof reply.catalog_branch!=='string' || !reply.catalog_branch ||
            reply.catalog_branch!==String(PosnicPro.local.get('branch_id_set')??'') ||
            reply.link!=='#/items' || view?.version!==1 ||
            !Object.keys(view).every(key=>nameFields.has(key)) ||
            typeof view.title!=='string' || !view.title.trim() ||
            (view.note!==undefined && typeof view.note!=='string') ||
            (view.itemEditor!==undefined && typeof view.itemEditor!=='boolean') ||
            !Array.isArray(view.columns) || view.columns.length!==3 ||
            !view.columns.every((label,i)=>label===['Current name','SKU','Reason'][i]) ||
            !Array.isArray(view.rows) || view.rows.length>50 || !Array.isArray(view.itemIds) ||
            view.itemIds.length!==view.rows.length)return false;
        const ids=new Set();
        return view.rows.every((row,i)=>{
            const id=view.itemIds[i];
            if(typeof id!=='string' || !/^[0-9a-f]{24}$/i.test(id) || ids.has(id.toLowerCase()))return false;
            ids.add(id.toLowerCase());
            return Array.isArray(row) && row.length===3 && typeof row[0]==='string' &&
                (typeof row[1]==='string' || Number.isSafeInteger(row[1])) && typeof row[2]==='string';
        });
    }
    // A grouped report is one decision. Never expose the first card or its
    // controls when another section cannot be rendered.
    function reportMetadata(view) {
      if (!view || (view.note!==undefined && typeof view.note!=='string') ||
          (view.paginate!==undefined && typeof view.paginate!=='boolean')) return false;
      // A column cannot be both money and a percentage. The table and CSV
      // would otherwise interpret the same number in different units.
      for (const column of [view.chartColumn, view.currencyColumn, view.percentageColumn]) {
        if (column!=null && (!Number.isInteger(column) || column<1 || !(column<view.columns?.length))) return false;
      }
      if (view.currencyColumns!==undefined) {
        const columns=view.currencyColumns;
        if (!Array.isArray(columns) || !columns.length || columns.length>10 || view.currencyColumn!=null ||
            !Number.isInteger(view.currencyDigits) || view.currencyDigits<0 || view.currencyDigits>4 ||
            new Set(columns).size!==columns.length ||
            columns.some(i=>!Number.isInteger(i) || i<1 || !(i<view.columns?.length) || i===view.percentageColumn)) return false;
      }
      if (view.currencyColumn!=null && (view.currencyColumn===view.percentageColumn ||
          !Number.isInteger(view.currencyDigits) || view.currencyDigits<0 || view.currencyDigits>4)) return false;
      return view.stats===undefined || (Array.isArray(view.stats) && view.stats.length<=8 &&
        view.stats.every(pair=>Array.isArray(pair) && pair.length===2 &&
          typeof pair[0]==='string' && !!pair[0].trim() &&
          (typeof pair[1]==='string' ? !!pair[1].trim() : Number.isFinite(pair[1]))));
    }
    // Stock values are fixed-point strings. A missing decimal place must
    // never shift a filtered total by a factor of ten.
    function catalogRows(view, digits, pricing) {
      if (!Array.isArray(view.itemIds) || view.itemIds.length!==view.rows.length ||
          new Set(view.itemIds).size!==view.rows.length ||
          !view.itemIds.every(id=>typeof id==='string' && /^[a-f0-9]{24}$/.test(id))) return false;
      const amount=new RegExp('^(?:0|[1-9][0-9]*)'+(digits?'\\.[0-9]{'+digits+'}':'')+'$');
      return view.rows.every(row=>{
        if (!Array.isArray(row) || row.length!==8 || !row.every(cell=>typeof cell==='string')) return false;
        if (!pricing) return [5,6].every(i=>row[i]==='—' || amount.test(row[i]));
        if (row[7]!=='Review increase') return !!row[7].trim() && row[5]==='-' && row[6]==='-';
        if (!amount.test(row[5]) || !amount.test(row[6]) || !/^(?:\d+\.?\d*|\.\d+)$/.test(row[3])) return false;
        const [whole,fraction='']=row[3].replace(/(\.\d*?)0+$/,'$1').split('.');
        const increase=BigInt(row[6].replace('.',''));
        return fraction.length<=digits && increase>0n &&
          BigInt((whole||'0')+fraction.padEnd(digits,'0'))+increase===BigInt(row[5].replace('.',''));
      });
    }

    // A report may request only registered column types. Original row indexes
    // remain the authority for item identity, filters, approvals and exports.
    function catalogSortValid(spec,pricing){
        if(spec===undefined)return true; // previously saved reports
        const columns=pricing?['text','text','decimal','decimal','percent','money','money','text']:
            ['text','text','text',null,'decimal','money','money','text'];
        return spec?.version===1 && Object.keys(spec).length===2 && Array.isArray(spec.columns) &&
            spec.columns.length===columns.length && spec.columns.every((v,i)=>v===columns[i]);
    }
    function tableSort(host,spec,labels,refresh){
        const bar=$('<div class="assist-table-sort">').appendTo(host);
        const label=$('<label>').text(i18n.t('lang_sort_by', 'Sort by')).appendTo(bar);
        const list=$('<select>').appendTo(label);
        $('<option value="">').text(i18n.t('lang_original_order', 'Original order')).appendTo(list);
        spec.columns.forEach((kind,i)=>{
            if(kind)$('<option>').val(String(i)).text(labels[i]).appendTo(list);
        });
        const reverse=$('<button type="button" disabled>').text(i18n.t('lang_direction', 'Direction')).appendTo(bar);
        const collator=new Intl.Collator(reportLocale(),{numeric:true,sensitivity:'base'});
        let descending=false;
        const update=()=>{
            const none=list.val()==='',text=spec.columns[Number(list.val())]==='text';
            const direction=none?'Direction':text?(descending?'Z → A':'A → Z'):(descending?'High first':'Low first');
            reverse.attr('data-order',descending?'descending':'ascending').prop('disabled',none).text(direction).attr('aria-label',none?direction:direction+' · Reverse sort order');
            refresh();
        };
        list.on('change',()=>{descending=spec.columns[Number(list.val())]!=='text';update();});
        reverse.on('click',()=>{descending=!descending;update();});
        return (indices,rows)=>{
            if(list.val()==='')return false;
            const col=Number(list.val()),kind=spec.columns[col];
            // Compare signed decimals exactly, including unit prices with more
            // fractional places than the outlet's final currency precision.
            const keys=new Map();
            for(const i of indices){
                const raw=rows[i][col].trim();
                if(kind==='text'){keys.set(i,raw||null);continue;}
                const value=kind==='percent'?raw.replace(/%$/,''):raw;
                const match=/^(-?)(\d{0,48})(?:\.(\d{0,10})0{0,40})?$/.exec(value);
                const key=match && (match[2] || match[3]) ?
                    BigInt(match[1]+(match[2]||'0')+(match[3]||'').padEnd(10,'0')):null;
                keys.set(i,key);
            }
            indices.sort((a,b)=>{
                const x=keys.get(a),y=keys.get(b);
                if(x===null || y===null)return x===y?a-b:x===null?1:-1;
                const delta=kind==='text'?collator.compare(x,y):x<y?-1:x>y?1:0;
                return (descending?-delta:delta) || a-b;
            });
            return true;
        };
    }
    function catalogPreview(view, report) {
      const pricing=view.marginScenario!==undefined;
      if (!pricing && view.valuation===undefined) return view.sortControl===undefined;
      if (!catalogSortValid(view.sortControl,pricing)) return false;
      if (pricing && view.valuation!==undefined) return false;
      const {count,currency,digits,fullNote}=(pricing?view.marginScenario:view.valuation) || {};
      if (report?.pageHashes!==undefined && (!Array.isArray(report.pageHashes) ||
          report.pageHashes.length!==Math.ceil(count/200) ||
          !report.pageHashes.every(hash=>typeof hash==='string' && /^[a-f0-9]{64}$/.test(hash)))) return false;
      if (pricing && (!Number.isInteger(report?.bps) || report.bps<1 || report.bps>9999 ||
          view.columns[5]!=='Price at '+(report.bps/100)+'%')) return false;
      return report?.intent===(pricing?'margin_review':'stock_valuation') &&
        view.layout===(pricing?'priceComparison':'visitHistory') && view.paginate===true &&
        Number.isSafeInteger(count) && count>=0 && view.rows.length===Math.min(count,50) &&
        Number.isInteger(digits) && digits>=0 && digits<=4 &&
        typeof currency==='string' && /^[A-Z]{3}$/.test(currency) &&
        typeof fullNote==='string' && !!fullNote.trim() && view.columns.length===8 &&
        (pricing?[2]:[4,5,6]).every(i=>typeof view.columns[i]==='string' && view.columns[i].endsWith('('+currency+')')) &&
        catalogRows(view,digits,pricing);
    }
    function reportShape(view, report, paginate) {
        const intent=report?.intent;
        const employee=['employee_performance','employee_ranking'].includes(intent);
        const limit=!paginate ? 100 : employee ? 10000 : intent==='tender_reconciliation' ? 1500 :
            ['supplier_performance','late_suppliers'].includes(intent) ? 1000 : 500;
        const adjustments=intent==='stock_movements' && report.stock_direction==='outliers' && view?.layout==='visitHistory';
        const width=adjustments ? (report.employee_ids?.length ? 11 : 9) : 8;
        const text=value=>typeof value==='string' && !!value.trim();
        return reportMetadata(view) && view.version===1 && text(view.title) && Array.isArray(view.columns) &&
            view.columns.length>=2 && view.columns.length<=width && view.columns.every(text) &&
            Array.isArray(view.rows) && view.rows.length<=limit && catalogPreview(view,report) && (view.rows.length>0 || text(view.note)) &&
            view.rows.every(row=>Array.isArray(row) && row.length===view.columns.length &&
                row.every(value=>value===null || typeof value==='string' || Number.isFinite(value)));
    }
    // Check the entire estimate before exposing any text, export or editor.
    // The server separately recomputes the signed plan on draft and approval.
    function allowedPurchaseQuantity(n,need,lot){
        const {minimum,multiple}=lot || {minimum:1,multiple:1};
        const max=Math.ceil(Math.max(need,minimum)/multiple)*multiple;
        return Number.isSafeInteger(n) && (n===0 || (n>=minimum && n<=max && n%multiple===0));
    }
    function budgetReportValid(reply){
        if(reply.intent!=='purchase_budget')return reply.budget_review===undefined;
        const {presentation:view,scope,budget_review:review}=reply;
        const budget=scope?.budget;
        if(budget?.supplier!==undefined && (typeof budget.supplier!=='string' || !budget.supplier.trim() ||
            budget.supplier.length>120 || (view && !view.title?.endsWith?.(' · '+budget.supplier))))return false;
        if(!budget || !Number.isSafeInteger(budget.limit) || budget.limit<=0 ||
            (budget.lot!==undefined && (!budget.lot || ![budget.lot.minimum,budget.lot.multiple].every(n=>Number.isSafeInteger(n) && n>0 && n<=1000000))) ||
            typeof budget.fast!=='boolean' || typeof budget.currency!=='string' || !/^[A-Z]{3}$/.test(budget.currency) ||
            scope.branch_id!==String(branch) || reply.link!=='#/purchaseorders' ||
            Object.keys(reply).some(k=>k!=='budget_review' && (/_review$|_snapshot$|_token$|_action_id$/.test(k) ||
                ['action','proposal','receipt_print','refund_request','restaurant_enable','presentations','split_amounts','invoice_list'].includes(k))))return false;
        if(view===undefined)return review===undefined && typeof reply.answer==='string' && !!reply.answer.trim();
        if(!reportShape(view,reply,true) || view.layout!=='stockPlanning' || view.paginate!==true ||
            view.currency!==budget.currency || !view.rows.length ||
            view.columns.join('|')!=='Item|Need|Buy|Unit cost|Spend|Status' ||
            !Array.isArray(view.stats) || view.stats.length!==4 ||
            !['Budget','Estimated spend','Unallocated','Fully covered'].every((label,i)=>
                Array.isArray(view.stats[i]) && view.stats[i].length===2 && view.stats[i][0]===label))return false;
        const cap=view.stats[0][1];
        if(typeof cap!=='string' || !/^\d{1,16}(?:\.\d{1,4})?$/.test(cap))return false;
        const digits=cap.split('.')[1]?.length||0;
        if(view.currencyDigits!==undefined && view.currencyDigits!==digits)return false;
        const minor=value=>{
            if(typeof value!=='string' || !/^\d{1,16}(?:\.\d{1,4})?$/.test(value) ||
                (value.split('.')[1]?.length||0)!==digits)return NaN;
            const n=Number(value.replace('.',''));
            return Number.isSafeInteger(n)?n:NaN;
        };
        if(minor(cap)!==budget.limit)return false;
        let spent=0,covered=0;
        for(const [item,need,buy,cost,total,status] of view.rows){
            const unit=cost==='—'?0:minor(cost);
            if(typeof item!=='string' || !item.trim() || !Number.isSafeInteger(need) || need<=0 ||
                !allowedPurchaseQuantity(buy,need,budget.lot) || (!unit && (buy || cost!=='—')) ||
                !Number.isSafeInteger(need*unit) || minor(total)!==buy*unit ||
                status!==(!unit?'Check cost':!buy?'Deferred':buy<need?'Partial':'Covered'))return false;
            spent+=buy*unit;
            if(spent>budget.limit)return false;
            if(buy>=need)covered++;
        }
        if(minor(view.stats[1][1])!==spent || minor(view.stats[2][1])!==budget.limit-spent ||
            view.stats[3][1]!==covered+' / '+view.rows.length)return false;
        if(review===undefined)return true;
        const products=review?.products;
        return digits===2 && review?.version===1 && typeof review.snapshot==='string' && /^[a-f0-9]{64}$/.test(review.snapshot) &&
            Array.isArray(products) && products.length===view.rows.length &&
            products.every(p=>typeof p?.id==='string' && /^[a-f0-9]{24}$/.test(p.id) && typeof p.supplier==='string' &&
                (!budget.supplier || p.supplier.trim().replace(/\s+/g,' ').toLowerCase()===budget.supplier.trim().replace(/\s+/g,' ').toLowerCase())) &&
            new Set(products.map(p=>p.id)).size===products.length &&
            products.some((p,i)=>p.supplier.trim() && view.rows[i][3]!=='—');
    }
    function healthInventory(rows,complete){
        if(rows.length!==4 || !rows.every(row=>Array.isArray(row) && row.length===2))return false;
        let unit;
        for(const [index,full,partial,excluded] of [
            [0,'Purchase cost','Known cost','Excluded from cost'],
            [1,'Retail value','Known retail','Excluded from retail']
        ]){
            const [label,value]=rows[index], [reason,count]=rows[index+2];
            if(reason!==excluded || typeof count!=='string' || !/^(0|[1-9]\d*)$/.test(count) ||
                !Number.isSafeInteger(Number(count)))return false;
            const missing=count!=='0';
            if((complete && missing) || label!==(missing?partial:full))return false;
            if(missing && value==='Unavailable')continue;
            const money=typeof value==='string' && /^([A-Z]{3}) (?:0|[1-9]\d*)(?:\.(\d{1,4}))?$/.exec(value);
            if(!money)return false;
            const format=money[1]+':'+(money[2]?.length || 0);
            if(unit && unit!==format)return false;
            unit=format;
        }
        return true;
    }
    function healthAccounts({rows,stats}){
        const bands=new Set(), totals=new Map(), precision=new Map();
        for(const row of rows){
            if(!Array.isArray(row) || row.length!==6)return false;
            const [age,code,bills,due,purchases,owed]=row;
            if(typeof age!=='string' || !age.trim() || typeof code!=='string' || !code.trim() ||
                bands.has(age+'|'+code))return false;
            bands.add(age+'|'+code);
            for(const [name,count,amount] of [['Receivable',bills,due],['Payable',purchases,owed]]){
                if(!Number.isSafeInteger(count) || count<0 || typeof amount!=='string' ||
                    !/^\d{1,16}(?:\.\d{1,4})?$/.test(amount))return false;
                const digits=amount.split('.')[1]?.length || 0;
                if(precision.has(code) && precision.get(code)!==digits)return false;
                precision.set(code,digits);
                const units=BigInt(amount.replace('.','')), key=name+' · '+code;
                if(!count && units!==0n)return false;
                totals.set(key,{digits,units:units+(totals.get(key)?.units || 0n)});
            }
        }
        // The API omits summary cards when more than four currencies are present.
        if(stats===undefined)return totals.size>8;
        if(!Array.isArray(stats) || stats.length!==totals.size)return false;
        return stats.every(pair=>{
            if(!Array.isArray(pair) || pair.length!==2 || !totals.has(pair[0]))return false;
            const {digits,units}=totals.get(pair[0]), text=String(units).padStart(digits+1,'0');
            totals.delete(pair[0]);
            return pair[1]===(digits?text.slice(0,-digits)+'.'+text.slice(-digits):text);
        });
    }
    function consistentHealth(reply){
        const views=reply.presentations;
        if(!Array.isArray(views) || !views.length || !Number.isFinite(Date.parse(reply.snapshot_at)))return false;
        let inventory=false, accounts=false, history=false;
        for(const view of views){
            if(view.snapshot_at===undefined){
                if(inventory || accounts)return false;
                history=true;
                continue;
            }
            if(view.snapshot_at!==reply.snapshot_at || view.layout!=='visitHistory' || view.waterfall ||
                view.chartColumn!=null || view.groupColumns || view.projection || view.composition || view.timeAxis)return false;
            const columns=view.columns.join('|');
            if(columns==='Measure|Value'){
                if(inventory || view.title!=='Current inventory' || !healthInventory(view.rows,reply.complete===true))return false;
                inventory=true;
            }else if(columns==='Age|Currency|Sales bills|Receivable|Purchases|Payable'){
                if(accounts || !healthAccounts(view))return false;
                accounts=true;
            }else return false;
        }
        // A shop without tracked products has no inventory table.
        return (reply.complete!==true || (history && accounts)) && consistentReview(reply);
    }
    function sameHealthTables(views,tables){
        const shown=views.filter(view=>!view.waterfall);
        const fields=['version','layout','title','currency','columns','rows','stats','note','warning'];
        return Array.isArray(tables) && tables.length===shown.length && tables.every((table,index)=>
            table && fields.every(field=>JSON.stringify(table[field])===JSON.stringify(shown[index][field])));
    }
    function completeReportGroup(reply){
        const views=reply.presentations;
        const hasReport=views!==undefined || reply.presentation!==undefined ||
            (reply.intent==='stock_valuation' && reply.breakdown!==undefined);
        if(hasReport && (reply.split_amounts!=null || reply.cash_review!=null))return false;
        const valid=view=>reportShape(view,reply,view?.paginate===true || Array.isArray(view?.orderIds));
        if(reply.intent==='stock_valuation' && reply.breakdown!==undefined && !valid(reply.breakdown))return false;
        if(reply.intent==='business_health' && (hasReport || reply.health_export))
            return !reply.presentation && Array.isArray(views) && views.every(valid) && consistentHealth(reply);
        if(views===undefined && reply.presentation!==undefined)return valid(reply.presentation) &&
            (reply.intent!=='business_performance' || consistentPerformance(reply));
        if(views===undefined)return true;
        if(!Array.isArray(views))return false;
        if(reply.presentation!==undefined && !(views.length &&
            JSON.stringify(reply.presentation)===JSON.stringify(views[0])))return false;
        if(!views.length)return [reply.answer,reply.summary].some(v=>typeof v==='string' && v.trim());
        return views.every(valid) && (reply.intent!=='business_performance' || consistentPerformance(reply));
    }
    function showReportProblem(reply){
        line(reportProblem(reply));
        // Offer only the static POS destination. Do not derive actions from rejected rows.
        if(reply.intent==='outstanding_orders' && reply.link==='#/purchaseorders'){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            recordLink(actions,'#/purchaseorders',i18n.t('lang_purchase_orders','Purchase orders'));
        }
    }
    function reportProblem(reply){
        if(reply.intent==='stock_ageing')return i18n.t('lang_assist_age_inconsistent','Inventory ageing unavailable. The stock values or product counts could not be verified. Run the report again.');
        if(reply.intent==='sales_forecast' || reply.presentation?.projection ||
            (Array.isArray(reply.presentations) && reply.presentations.some(v=>v?.projection)))
            return i18n.t('lang_assist_forecast_inconsistent','Forecast unavailable because the report data is inconsistent. Run the report again.');
        return i18n.t('lang_assist_incomplete_group','Some report sections could not be verified. Run the report again before using these figures.');
    }
    function businessReport(view, scope, paginate = false, intent, views=[view], report) {
        const employeeTable=['employee_performance','employee_ranking'].includes(intent);
        if(!reportShape(view,report,paginate))return;
        // Keep ledger values numeric for sorting and export. Display tiny
        // movements in the same decimal notation as the stock editor.
        const stockLabel=value=>['stock_movements','stock_received'].includes(intent) &&
            Number.isFinite(value) && value!==0 && Math.abs(value)<0.000001 && Math.abs(value)>=1e-9
            ? value.toFixed(9).replace(/0+$/,'') : value;
        const adjustmentReview=intent==='stock_movements' && report?.stock_direction==='outliers' && view?.layout==='visitHistory';
        const productEarnings = ['product_revenue','product_profit','product_margin','negative_product_margin','zero_tax_sales','product_loss'].includes(intent);
        const moneyCell=(value,column)=>Number.isFinite(value)&&(view.currencyColumn===column||
            (view.layout==='profitReconciliation' && column>0)||
            (view.currencyColumns?.includes(column) ?? (productEarnings && column>=2 && column!==view.percentageColumn)))&&
            Number.isInteger(view.currencyDigits)&&view.currencyDigits>=0&&view.currencyDigits<=4
            ?value.toLocaleString(reportLocale(),{minimumFractionDigits:view.currencyDigits,maximumFractionDigits:view.currencyDigits}):null;
        const scalar = v => typeof v === 'string' || Number.isFinite(v);
        if(view.composition && view.columns[0]==='Payment method'){
            view={...view,rows:view.rows.map(([label,...values])=>[paymentLabel(label),...values])};
        }
        const salesTrend = ['day','hour','weekday'].includes(view.timeAxis) && view.columns.length===3 &&
            view.columns[2]==='Transactions';
        const card = $('<section class="assist-business-report">').toggleClass('assist-sales-series',salesTrend).toggleClass('assist-wallet-card',intent==='loyalty_points').appendTo(feed);
        const staffSales=['shift_performance','staff_commission'].includes(intent);
        const heading=$('<h3>').text(view.title).appendTo(card);
        let periodLabel=scope?.asOf ? reportPeriod({...scope,from:scope.asOf,to:scope.asOf}) : reportPeriod(scope);
        if(intent==='no_sale_items' && scope?.from===null)periodLabel='All available history';
        if(staffSales && periodLabel)heading.text(view.title.split(' · ')[0]);
        if(intent==='business_health' && view.layout==='visitHistory'){
            periodLabel='Snapshot at report time';
            if(Number.isFinite(Date.parse(view.snapshot_at)) && scope?.timezone){
                try {
                    periodLabel='Snapshot · '+new Intl.DateTimeFormat(undefined,{timeZone:scope.timezone,
                        dateStyle:'medium',timeStyle:'short'}).format(new Date(view.snapshot_at));
                } catch { /* Keep the snapshot label when the outlet zone is unavailable. */ }
            }
        }
        $('<small>').text([scope?.outlet,periodLabel,scope?.timezone].filter(Boolean).join(' · ')).appendTo(card);
        if(typeof view.warning==='string' && view.warning)
            $('<p role="status" class="assist-report-warning">').text(view.warning).appendTo(card);
        const invalidHours=intent==='busy_hours' && view.weekdayCounts!=null && !validHourlyMatrix(view);
        if(invalidHours)$('<p class="assist-report-warning" role="status">').text(i18n.t('lang_weekday_counts_could_not_be_verified_showi', 'Weekday counts could not be verified. Showing reported hourly totals only.')).appendTo(card);
        const inlineCount=intent==='low_stock' && Array.isArray(view.stats) && view.stats.length===1 &&
            view.stats[0]?.[0]===view.title && Number.isSafeInteger(view.stats[0][1]) && view.stats[0][1]>=0;
        if(inlineCount)heading.text(view.title+' ('+view.stats[0][1]+')');
        if (Array.isArray(view.stats) && !invalidHours && !inlineCount) {
            const list = $('<dl>').appendTo(card);
            const statTicks=trendTicks(view);
            const compareMetrics=view.layout==='performanceReview';
            const groupMetrics=salesTrend || intent==='business_performance' || compareMetrics;
            for (const pair of view.stats.slice(0, 8)) {
                if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(scalar)) continue;
                const cell = $('<div>').appendTo(list);
                $('<dt>').text(pair[0]).appendTo(cell);
                let display=stockLabel(pair[1]);
                // Group KPI digits without rounding the original amount or changing its export.
                if(groupMetrics && /^-?\d+(?:\.\d{1,4})?$/.test(String(display))){
                    const digits=String(display).split('.')[1]?.length||0;
                    const n=Number(display);
                    if(Number.isSafeInteger(Math.round(n*10**digits)) && n.toFixed(digits)===String(display))
                        display=n.toLocaleString(reportLocale(),{minimumFractionDigits:digits,maximumFractionDigits:digits});
                }
                if(groupMetrics && String(display).length>=9){
                    cell.addClass('assist-wide-stat').toggleClass('assist-long-stat',String(display).length>11);
                }
                const value=$('<dd>').text(display).appendTo(cell);
                if(compareMetrics){
                    const measure=view.rows.find(row=>row[0]===pair[0] && row[2]===pair[1]);
                    if(measure && /^[+-]?\d+(?:\.\d+)?$/.test(measure[3])){
                        const delta=Number(measure[3]);
                        const direction=delta>0?'up':delta<0?'down':'flat';
                        $('<small class="assist-metric-change">').attr('data-direction',direction)
                            .text(delta===0?'Unchanged':(delta>0?'Up ':'Down ')+String(measure[3]).replace(/^[+-]/,''))
                            .appendTo(value);
                    }
                }
                const column=view.columns.indexOf(pair[0]);
                if(column>0 && !view.projection) statTrend(value,view,column,statTicks);
                else if(salesTrend && (['daily_sales','hourly_sales'].includes(intent) ||
                    (intent==='business_performance' && view.section==='daily_sales' &&
                        view.currencyColumn===1 && view.chartColumn===1 && view.timeAxis==='day')) &&
                    pair===view.stats[2] && pair[0]==='Average bill' && !view.projection)
                    statTrend(value,view,view.currencyColumn,statTicks,true);
            }
        }
        if(intent==='business_performance' && view.timeAxis==='day' && view.profitBasis)profitCalculation(card,view);
        if (!view.rows.length) {
            $('<p>').text(view.note).appendTo(card);
            return;
        }
        const index = view.chartColumn;
        const weights=view.composition===true ? compositionWeights(view) : null;
        const mismatch=view.composition===true && !weights;
        const weightTotal=weights?.reduce((sum,n)=>sum+n,0);
        function shareLabel(i,value) {
            if(weights && index===2 && value===0 && weights[i]>0)return '<0.01%';
            if(weights && index===2 && value===100 && weights[i]<weightTotal)return '>99.99%';
            return value+'%';
        }
        if(mismatch)$('<p role="status" class="assist-report-warning">')
            .text(i18n.t('lang_assist_unverified_shares','Could not verify these payment shares. Check the source amounts before using this report.')).appendTo(card);
        const chartable = !mismatch && !(weights && view.rows.length===1) && Number.isInteger(index) && index > 0 && index < view.columns.length &&
            // Opposite extremes can overflow the scale even when each value
            // is finite. Preserve the table instead of plotting an invalid axis.
            view.rows.every(row => Number.isFinite(row[index]) && Math.abs(row[index])<=Number.MAX_SAFE_INTEGER);
        const controls = $('<div class="assist-display-options">').appendTo(card);
        const reportPosition=++reportSequence;
        const pane = $('<div class="assist-data-pane">').appendTo(card);
        if(view.customerProducts)pane.addClass('assist-shopper-products');
        if(view.projection)pane.addClass('assist-outlook-table');
        if(['performanceReview','profitReconciliation'].includes(view.layout))pane.addClass('assist-performance-table');
        if(view.layout==='variants')pane.addClass('assist-variant-table');
        if ((intent==='below_purchase_cost' && view.rows.length<=5) ||
            (view.layout==='visitHistory' && view.rows.length<=3) ||
            (view.layout==='basketCheck' && view.rows.length<=5)) pane.addClass('assist-short-report');
        if (view.layout==='priceComparison') pane.addClass('assist-price-comparison').toggleClass('assist-monthly-prices',view.monthly===true).toggleClass('assist-balance-table',view.columns[6]==='Due');
        const compact = view.compactPages===true && view.layout==='visitHistory' && card.width()<520;
        if (compact) pane.addClass('assist-short-report');
        const pageSize = paginate ? (compact ? 2 : view.layout==='capabilities' ? 5 : view.layout==='priceComparison' ? 3 : 10) : view.rows.length;
        let allRows = view.rows.map((_,i) => i);
        let matches = allRows;
        let offset = 0;
        const supplierReport=['supplier_performance','late_suppliers'].includes(intent);
        const summary=supplierReport && views[0]===view && Array.isArray(views[1]?.supplierGroups) &&
            views[1].supplierGroups.length===views[1].rows?.length && views[1].supplierGroups.every((g,i)=>
                Number.isInteger(g) && view.rows[g]?.[0]===views[1].rows[i][1]);
        const detail=supplierReport && views[1]===view && Array.isArray(view.supplierGroups) &&
            view.supplierGroups.length===view.rows.length && view.supplierGroups.every((g,i)=>
                Number.isInteger(g) && views[0]?.rows?.[g]?.[0]===view.rows[i][1]);
        let supplierSelect,deliveryState;
        const pricing=intent==='margin_review' && view.marginScenario;
        const priceSearch=view.layout==='priceComparison' && ['supplier_terms','alternative_suppliers','supplier_prices','cheapest_supplier','purchase_increases'].includes(intent);
        const directory=intent==='features_help' && view.layout==='capabilities';
        if(directory)card.addClass('assist-task-directory');
        const searchable = paginate && !chartable && (!staffSales || view.rows.length>2) && (directory || pricing || priceSearch || view.layout === 'visitHistory' || view.layout === 'stockPlanning' || employeeTable) &&
            (view.rows.length > 1 || view.columns[5]==='Pattern');
        const drafts = view.layout === 'visitHistory' && view.draftColumn === 2 && view.columns.length === 3;
        const expenseColumns={expense_categories:[3],expense_comparison:[2,3],expense_outliers:[4,3]}[intent];
        const expensePeaks=new Map();
        if(Array.isArray(expenseColumns)){
            for(const row of view.rows){
                const peak=Math.max(...expenseColumns.map(i=>Number(row[i])));
                if(Number.isFinite(peak))expensePeaks.set(row[1],Math.max(peak,expensePeaks.get(row[1])||0));
            }
        }
        const generation = scopeRevision;
        const toolbar = searchable ? $('<div class="assist-report-filter">').insertBefore(pane) : null;
        const customerSales=customerSalesView(view,intent,toolbar);
        const staleDrafts=new Set();
        function draftActions(cell,value,name,index) {
            cell.addClass('assist-draft-text');
            const actions = $('<div class="assist-record-actions">').appendTo(cell);
            const copy = $('<button type="button">').text(i18n.t('lang_copy_draft','Copy draft'))
                .attr('aria-label','Copy draft for '+name).appendTo(actions);
            const status = $('<span role="status">').appendTo(actions);
            function showRefresh(){
                // A settlement or correction invalidates this exact draft.
                // Refresh through the normal queue without replacing unsent text.
                status.text(i18n.t('lang_balance_changed_review_current_amounts_bef', 'Balance changed. Review current amounts before sharing.'));
                cell.contents().not(actions).remove();
                cell.prev('td').text(i18n.t('lang_needs_review', 'Needs review'));
                copy.off('click').attr({'aria-label':'Refresh payment reminders','data-refresh-reminders':''})
                    .text(i18n.t('lang_refresh_reminders', 'Refresh reminders')).on('click',()=>{
                        if(generation!==scopeRevision || !cell[0].isConnected ||
                            String(PosnicPro.local.get('branch_id_set'))!==scope.branch_id){
                            status.text(i18n.t('lang_reopen_this_report_in_its_original_outlet', 'Reopen this report in its original outlet.'));
                            return;
                        }
                        if(pendingCash?.awaitingResolution())return;
                        if(sending||queue.length){status.text(i18n.t('lang_finish_the_queued_requests_before_refreshi', 'Finish the queued requests before refreshing.'));return;}
                        if(scope.overdue_range && !/^(?:(?:at least|more than|under|up to|exactly) \d{1,5}|\d{1,5} to \d{1,5}) days?$/.test(scope.overdue_range)){
                            status.text(i18n.t('lang_request_fresh_payment_reminders_before_cop', 'Request fresh payment reminders before copying.'));
                            return;
                        }
                        const prompt=scope.overdue_range?
                            'Draft one reminder per '+(view.perBill?'invoice':'customer')+' for customers '+scope.overdue_range+' overdue':
                            view.perBill?'Draft a reminder for each overdue invoice, do not send':'Prepare payment reminders for overdue customers';
                        enqueue({text:prompt,keyboardChoice:true});
                        renderQueue();drain();
                    });
            }
            if(staleDrafts.has(index))return showRefresh();
            copy.on('click',async () => {
                if (generation !== scopeRevision || !cell[0].isConnected ||
                    String(PosnicPro.local.get('branch_id_set')) !== scope?.branch_id) {
                    status.text(i18n.t('lang_reopen_this_report_in_its_original_outlet', 'Reopen this report in its original outlet.'));
                    return;
                }
                const signature=view.draftChecks?.[index];
                const customerId=view.customerIds?.[index];
                if(!/^[a-f0-9]{64}$/.test(signature) || !/^[a-f0-9]{24}$/i.test(customerId) || typeof view.perBill!=='boolean'){
                    status.text(i18n.t('lang_request_fresh_payment_reminders_before_cop', 'Request fresh payment reminders before copying.'));
                    return;
                }
                copy.prop('disabled',true);
                status.text('Checking balance…');
                try {
                    const checked=await request('reports/payment-reminders/verify',{
                        signature,perBill:view.perBill,report_branch:scope.branch_id,overdue_range:scope.overdue_range
                    });
                    if(generation!==scopeRevision || !cell[0].isConnected ||
                        String(PosnicPro.local.get('branch_id_set'))!==scope.branch_id ||
                        checked?.customerId!==customerId || checked.signature!==signature ||
                        JSON.stringify(checked.row)!==JSON.stringify(view.rows[index])){
                        status.text(i18n.t('lang_could_not_verify_this_draft_request_fresh', 'Could not verify this draft. Request fresh reminders.'));
                        return;
                    }
                } catch(error) {
                    if(error.status===409){
                        staleDrafts.add(index);
                        showRefresh();
                        return;
                    }
                    status.text(
                        error.status===403?'Reopen the report with receivables access.':'Could not verify this balance. Try again.');
                    return;
                } finally {
                    copy.prop('disabled',false);
                    if(staleDrafts.has(index)&&cell[0].isConnected)copy.trigger('focus');
                }
                copy.prop('disabled',true);
                try {
                    await navigator.clipboard.writeText(value);
                    status.text(i18n.t('lang_copied', 'Copied'));
                } catch {
                    status.text(i18n.t('lang_select_the_draft_text_to_copy_it_manually', 'Select the draft text to copy it manually.'));
                } finally {
                    copy.prop('disabled',false);
                }
            });
        }
        let pages, showPage;
        const ranking=chartable && rankedShares(view,views,index);
        const bridge=chartable && waterfallSteps(view,index);
        const hourly=chartable && validHourlyMatrix(view);
        const calendar=chartable && calendarSeries(view,index);
        if(calendar && paginate)pane.addClass('assist-short-report');
        const funnel=chartable && view.layout==='funnel' && view.rows.length>=2 && view.rows.length<=10 &&
            view.rows[0][index]>0 && view.rows.every((row,i)=>typeof row[0]==='string' &&
                Number.isSafeInteger(row[index]) && row[index]>=0 && (!i || row[index]<=view.rows[i-1][index]));
        const palette = ['#286ab7','#387b55','#be661b','#8359a5','#756126','#287882','#a44b69','#607187'];
        const composition=chartable && weights && view.rows.length<=palette.length;
        const pie=composition && view.rows.length<=5 && view.rows.filter(r=>r[index]>0).length>=2;
        const grouped=!chartable && Array.isArray(view.groupColumns) && view.groupColumns.length===2 &&
            new Set(view.groupColumns).size===2 && view.rows.length<=12 &&
            typeof view.currency==='string' && Number.isInteger(view.currencyDigits) &&
            view.currencyDigits>=0 && view.currencyDigits<=4 &&
            view.groupColumns.every(k=>Number.isInteger(k) && k>0 && k<view.columns.length &&
                view.rows.every(row=>typeof row[0]==='string' && Number.isFinite(row[k]) &&
                    Math.abs(row[k])<=Number.MAX_SAFE_INTEGER));
        const stacked=chartable && view.distribution===true && view.rows.length<=6 &&
            view.rows.every(row=>row[index]>=0 && typeof row[0]==='string') &&
            Number.isFinite(view.rows.reduce((s,row)=>s+row[index],0)) && view.rows.some(row=>row[index]>0);
        const ticks=chartable && trendTicks(view);
        // Project only verified sales series. Tables, exports and source rows
        // stay in their original order, even when the selected date is a gap.
        const averages=ticks && salesTrend && !view.projection && index===1 &&
            (['daily_sales','hourly_sales'].includes(intent) ||
             (intent==='business_performance' && view.section==='daily_sales')) &&
            billAverageTrend(view);
        let measure='sales',measureMode=true,measureBox,alternateSeries;
        if(averages){
            const averageLabel=i18n.t('lang_average_bill','Average bill');
            const unit=view.columns[1].match(/\s*\([^()]+\)$/)?.[0] || '';
            const labels={sales:view.columns[1],bills:view.columns[2],average:averageLabel+unit};
            measureBox=$('<label class="assist-chart-measure">').insertBefore(pane);
            $('<span>').text(i18n.t('lang_chart','Chart')).appendTo(measureBox);
            const picker=$('<select>').appendTo(measureBox);
            for(const [key,text] of Object.entries(labels))
                $('<option>').val(key).text(text).appendTo(picker);
            picker.on('change',function(){
                measure=this.value;
                draw(measureMode);
            });
            // Keep all three readings available to screen readers at each point.
            alternateSeries={...view,columns:[...view.columns,labels.average],
                rows:view.rows.map((row,i)=>[...row,averages[i]])};
        }
        const comparable=comparisonRows(view,averages,ranking);
        let pair;
        const canShade=ticks && !view.projection && view.rows.every(row=>row[index]>=0) &&
            ticks.some((tick,i)=>i>0 && tick===ticks[i-1]+1 && (view.rows[i][index]>0 || view.rows[i-1][index]>0));
        const x=view.scatterColumn;
        const canScatter=ticks && !view.projection && Number.isInteger(x) && x>0 && x!==index &&
            x<view.columns.length && view.rows.length>=3 &&
            view.rows.every(row=>Number.isSafeInteger(row[x]) && row[x]>=0) &&
            view.rows.some(row=>row[x]!==view.rows[0][x]);
        let selectedShare;
        pane.on('inspectMetric',(_,i)=>inspectReportRow(i,false));
        pane.on('openMetric',(_,i)=>{
            if(!matches.includes(i))return;
            pane.data('trendSelection',i);
            card.find('.assist-spark input').trigger('showTrend',[i]);
            inspectReportRow(i);
        });
        function inspectReportRow(i,moveFocus=true) {
            // Match by source position, including repeated labels and paged tables.
            const position=matches.indexOf(i);
            if(position<0)return;
            const first=Math.floor(position/pageSize)*pageSize;
            // Slider scrubbing must leave the input focused and avoid rebuilding
            // the same table for every pointer movement.
            if(moveFocus || first!==offset){
                if(showPage)showPage(first);
                else draw(false);
            }
            pane.find('tbody .assist-selected-row').removeClass('assist-selected-row').removeAttr('aria-current');
            const selected=pane.find('tbody tr').eq(position-first).attr({'tabindex':'-1','aria-current':'true'}).addClass('assist-selected-row');
            if(!moveFocus)return;
            selected[0]?.focus({preventScroll:true});
            selected[0]?.scrollIntoView({block:'nearest',inline:'nearest'});
        }
        function draw(chart) {
            const seriesMode=chart===true || chart==='area';
            if(measureBox){
                measureBox.prop('hidden',!seriesMode);
                if(seriesMode)measureMode=chart;
            }
            if (pages) pages.toggle(!chart && matches.length > pageSize);
            pane.removeData('sourceRow').empty().scrollTop(0);
            pane.next('.assist-bar-detail').remove();
            if(chart)pane.removeAttr('role tabindex aria-label');
            if (!matches.length) {
                if(!customerSales)$('<p class="assist-report-note">').text(pricing && pricing.count>view.rows.length?'No matches in the preview. Load all products to search the full report.':priceSearch && view.totalRows>view.rows.length?'No matches in the preview. Load all rows to search the full report.':'No matching rows. Clear the search to see all results.').appendTo(pane);
                return;
            }
            controls.children().each(function () { $(this).attr('aria-pressed', $(this).data('chart') === chart); });
            if(chart==='compare' && comparable){
                if(!pair)pair=ranking ? [0,1] : [view.rows.length-2,view.rows.length-1];
                return drawPair(pane,view,comparable,pair,i=>{
                    if(averages)pane.data('trendSelection',i);
                    inspectReportRow(i);
                });
            }
            if(chart==='grouped')return drawGrouped(pane,view);
            if(chart==='calendar')return drawCalendar(pane,view,index,calendar,inspectReportRow);
            if(chart==='pareto')return drawPareto(pane,view,ranking);
            if(chart==='waterfall')return drawWaterfall(pane,view,bridge);
            if(chart==='hourly') return drawHourlyMatrix(pane,view);
            if(chart==='weekdays')return drawCheckoutDetails(pane,view);
            if (!chart && view.projection) {
                const f=view.projection;
                $('<p class="assist-report-note">').text(f.month+' forecast '+view.currency+' '+f.value+
                    ' · Historical error range '+f.low+' to '+f.high).appendTo(pane);
            }
            if (chart) {
                if(measureBox && seriesMode && measure!=='sales'){
                    const series=measure==='bills'?{...alternateSeries,currencyDigits:0}:alternateSeries;
                    const column=measure==='bills'?2:3;
                    const points=series.rows.map(row=>row[column]);
                    return drawTimeSeries(pane,series,column,Math.min(0,...points),Math.max(0,...points),ticks,chart,view.currencyDigits);
                }
                if(!measureBox || !seriesMode)$('<strong>').text(view.projection ? 'Sales and forecast ('+view.currency+')' : view.columns[index]).appendTo(pane);
                if(funnel)return drawFunnel(pane,view,index);
                if(stacked)return stackedDistribution(pane,view,index,moneyCell);
                const values = view.rows.map(row => row[index]);
                const min = Math.min(0, ...values);
                const max = Math.max(0, ...values);
                const span = (max - min) || 1;
                const zero = -min / span * 100;
                if (drawTimeSeries(pane, view, index, min, max, ticks, chart)) return;
                if (composition) {
                    const sum = weights.reduce((a,b)=>a+b,0);
                    const edges=[];
                    let start = 0;
                    const stops = view.rows.map((row, i) => {
                        const end = start + weights[i] / sum * 100;
                        edges.push(end);
                        const stop = palette[i] + ' ' + start + '% ' + end + '%';
                        start = end;
                        return stop;
                    });
                    const wheel=$('<div aria-hidden="true">').addClass(chart==='pie'?'assist-pie':'assist-donut')
                        .css('background','conic-gradient('+stops.join(',')+')').appendTo(pane);
                    const status=$('<div class="assist-share-status" role="status">').appendTo(pane);
                    const keys=$('<div class="assist-share-keys" role="group">').attr('aria-label',view.title).appendTo(pane);
                    const inspect=$('<button type="button" class="assist-share-inspect">')
                        .text(i18n.t('lang_view_in_table','View in table')).appendTo(pane)
                        .on('click',()=>inspectReportRow(selectedShare));
                    const amount=row=>index===2 && view.currency && row[1]!=null?
                        (moneyCell(row[1],1)??row[1])+' '+view.currency:'';
                    const select=i=>{
                        selectedShare=i;
                        pane.data('sourceRow',i);
                        const row=view.rows[i];
                        const money=amount(row);
                        status.text([row[0],shareLabel(i,row[index]),money].filter(Boolean).join(' · '));
                        inspect.attr('aria-label',i18n.t('lang_view_in_table','View in table')+' · '+row[0]);
                        keys.children().each(function(j){$(this).attr('aria-pressed',i===j);});
                    };
                    view.rows.forEach((row,i)=>{
                        const key=$('<button type="button">').css('border-inline-start','5px solid '+palette[i])
                            .on('focus click',()=>select(i))
                            .on('pointermove',e=>{
                                // Scrolling a focused key under a stationary mouse must not change the selection.
                                if(chartHover(e))select(i);
                            }).appendTo(keys);
                        const label=$('<span>').text(row[0]).appendTo(key);
                        if(amount(row))$('<small>').text(amount(row)).appendTo(label);
                        $('<b>').text(shareLabel(i,row[index])).appendTo(key);
                    });
                    // Wait for a completed tap. A swipe must leave the drill-down target intact.
                    wheel.on('pointermove click',function(e){
                        if(e.type==='pointermove' && !chartHover(e))return;
                        const box=this.getBoundingClientRect();
                        const x=e.clientX-box.left-box.width/2,y=e.clientY-box.top-box.height/2;
                        const radius=Math.hypot(x,y)/(box.width/2);
                        if(radius>1 || radius<(chart==='pie'?0.01:0.63))return;
                        const position=(Math.atan2(x,-y)*50/Math.PI+100)%100;
                        const i=edges.findIndex(end=>end>position);
                        if(i>=0)select(i);
                    });
                    select(selectedShare??weights.indexOf(Math.max(...weights)));
                    return;
                }
                const bars=$('<div class="assist-bars">').appendTo(pane);
                const tip=$('<div class="assist-bar-detail" role="status">').insertAfter(pane);
                const inspect=i=>{
                    const row=view.rows[i];
                    const detail=view.columns.map((label,k)=>{
                        if(k===0)return row[k]??i18n.t('lang_unavailable','Unavailable');
                        return label+' · '+(k===index ? bars.children().eq(i).find('b').text() :
                            moneyCell(row[k],k)??row[k]??i18n.t('lang_unavailable','Unavailable'));
                    });
                    if(intent==='comparison' && view.columns[0]==='Period' && view.rows.length===2 && scope?.previous_from){
                        const period=reportPeriod(i===0?{...scope,from:scope.previous_from,to:scope.previous_to}:scope);
                        if(period)detail.push(period);
                    }
                    pane.data('sourceRow',i);
                    tip.text(detail.join('  /  '));
                };
                for (const [i, row] of view.rows.entries()) {
                    const bar = $('<button type="button" class="assist-bar-row">').appendTo(bars);
                    const name=row[0]??i18n.t('lang_unavailable','Unavailable');
                    $('<span>').text(name).appendTo(bar);
                    const amount=moneyCell(row[index],index)??row[index].toLocaleString(reportLocale(),{maximumSignificantDigits:17});
                    const label=view.percentageColumn===index ? shareLabel(i,row[index]) : amount;
                    $('<b>').text(label).appendTo(bar);
                    bar.attr('aria-description',view.columns[index]+' · '+i18n.t('lang_view_in_table','View in table'))
                        .toggleClass('is-negative',row[index]<0)
                        .on('focus pointerdown',function(event){
                            inspect(i);
                            // Reveal the breakdown with keyboard focus when both fit.
                            // Keep the pointer target stationary during a click or tap.
                            if(event.type!=='focus' || !this.matches(':focus-visible'))return;
                            const scroller=this.closest('.assist-report-body,.assist-feed');
                            if(!scroller)return;
                            const top=this.getBoundingClientRect().top;
                            const bottom=tip[0].getBoundingClientRect().bottom;
                            const bounds=scroller.getBoundingClientRect();
                            if(bottom>bounds.bottom && bottom-top+8<=scroller.clientHeight)
                                scroller.scrollTop+=Math.ceil(bottom-bounds.bottom)+4;
                        })
                        .on('pointermove',e=>{if(chartHover(e))inspect(i);})
                        .on('click',()=>inspectReportRow(i));
                    {
                        const track = $('<span class="assist-bar-track" aria-hidden="true">').appendTo(bar);
                        if (min < 0) $('<span>').css('inset-inline-start', zero + '%').appendTo(track);
                        $('<i>').css({
                            width: Math.abs(row[index]) / span * 100 + '%',
                            'margin-inline-start': Math.min(zero, (row[index] - min) / span * 100) + '%',
                        }).appendTo(track);
                    }
                }
                tip.text(i18n.t('lang_assist_bar_hint','Select a bar to view its row in the table.'));
                return;
            }
            const table = $('<table>').attr('aria-label', view.title).appendTo(pane);
            if (view.columns.length===4 && view.currencyColumn!=null && view.percentageColumn!=null)
                table.addClass('assist-unit-summary');
            if (Array.isArray(view.itemIds)) table.addClass('assist-catalog-table');
            const nameReview = Array.isArray(view.itemIds) && view.columns.length===3 && view.columns[1]==='SKU' && view.columns[2]==='Reason';
            if (nameReview) table.addClass('assist-name-review');
            const compactCatalog = nameReview || (Array.isArray(view.itemIds) && view.columns.length===5 && view.columns[1]==='SKU') || view.layout==='priceComparison';
            const planning = salesTrend || productEarnings || ['stockPlanning','visitHistory','customerSegments','basketCheck'].includes(view.layout);
            if (compactCatalog || planning) table.addClass('assist-product-metrics');
            if (planning) table.addClass('assist-planning-table');
            if (view.columns.length===2 && view.columns[0]==='Measure' && ['Amount','Value'].includes(view.columns[1]))
                table.addClass('assist-measure-table');
            if (intent==='schedule_management' && view.columns.length===5) table.addClass('assist-run-history');
            const ledger=(intent==='stock_movements' && !adjustmentReview) || (intent==='weekday_sales' && view.timeAxis==='dayGroups');
            if (ledger) table.addClass('assist-ledger');
            if (adjustmentReview && view.columns.length>=9)
                table.addClass('assist-adjustment-table');
            if (['reversal_review','refund_patterns','cancellation_patterns'].includes(intent))
                table.addClass('assist-reversal-table');
            if (['order_match','order_exceptions'].includes(intent))table.addClass('assist-order-check-table');
            if (view.barcodeColumn===2) table.addClass('assist-barcode-table');
            if (view.recommendationColumn === 4) table.addClass('assist-promotion-table');
            if (drafts) table.addClass('assist-draft-table');
            pane.attr({'role':'region','aria-label':view.title+' results · '+reportPosition,tabindex:pane.closest('.assist-report-body').length?-1:0});
            const head = $('<tr>').appendTo($('<thead>').appendTo(table));
            const reorder = view.layout==='stockPlanning' && view.columns.length===8 &&
                view.columns[6]==='SKU' && view.columns[7]==='Unit';
            const headings=reorder ? view.columns.slice(0,6) : view.columns;
            for (const label of headings) $('<th scope="col">').text(label).appendTo(head);
            const sort=card.find('.assist-table-sort select').val();
            if(sort)head.children().eq(Number(sort)).attr('aria-sort',
                card.find('.assist-table-sort button').attr('data-order'));
            const body = $('<tbody>').appendTo(table);
            for (const index of matches.slice(offset,offset+pageSize)) {
                const row = view.rows[index];
                const tr = $('<tr>').appendTo(body);
                if(view.layout==='performanceReview' && ['Gross profit','Net profit'].includes(row[0]))
                    tr.addClass('assist-profit-total');
                const itemId = Array.isArray(view.itemIds) && view.itemIds[index];
                row.forEach((value, column) => {
                    if(reorder && column>=6)return;
                    const cell = $('<td>').appendTo(tr);
                    if(sort===String(column))cell.addClass('assist-sorted-value');
                    if(directory){
                        const [title,...details]=String(value??'').split('\n');
                        $('<span>').text(title).appendTo(cell);
                        if(details.length)$('<small>').text(details.join(' ')).appendTo(cell);
                        return;
                    }
                    if(summary && views[1].rows.length>1 && (column===0 || (column===3 && value>0))){
                        const lateOnly=column===3;
                        $('<button type="button">').addClass(lateOnly?'assist-late-count':'assist-view-supplier').text(lateOnly?value+' late':value)
                            .attr('aria-label',lateOnly?value+' late deliveries for '+row[0]:'View deliveries for '+value).appendTo(cell).on('click',()=>{
                                const target=filteredReports.get(views[1]);
                                if(!target?.state?.length)return;
                                card.closest('.assist-report-workspace').find('.assist-report-switch button').eq(1).trigger('click');
                                target.card.find('input[type=search]').val('');
                                target.select?.val(String(index));
                                target.state.val(lateOnly?'Late':'').trigger('change');
                                (lateOnly || !target.select?target.state:target.select).trigger('focus');
                                const container=target.card.closest('.assist-report-body,.assist-feed')[0];
                                if(container)container.scrollTop+=target.card[0].getBoundingClientRect().top-container.getBoundingClientRect().top-6;
                            });
                        return;
                    }
                    if(reorder && column===0){
                        $('<strong>').text(value).appendTo(cell);
                        $('<small class="assist-stock-identity">').text('SKU '+row[6]+' · Unit '+row[7]).appendTo(cell);
                        return;
                    }
                    if (ledger || (compactCatalog && column>1) || (planning && column>0)) cell.attr('data-label',view.columns[column]);
                    if (value === null) {
                        cell.text(i18n.t('lang_unavailable', 'Unavailable'));
                        return;
                    }
                    const orderId = view.orderIds?.[index];
                    const customerId = Array.isArray(view.customerIds) && view.customerIds[index];
                    if (column === 0 && typeof customerId === 'string' && /^[a-f0-9]{24}$/i.test(customerId)) {
                        $('<a>').attr('href','#/customers/'+customerId).text(value).appendTo(cell).on('click',event=>{
                            if (generation!==scopeRevision || String(PosnicPro.local.get('branch_id_set'))!==scope?.branch_id) {
                                event.preventDefault();
                                return;
                            }
                            if (!event.ctrlKey && !event.metaKey && !event.shiftKey) setOpen(false);
                        });
                    } else if (column === 0 && typeof orderId === 'string' && /^[a-f0-9]{24}$/i.test(orderId)) {
                        const target = intent === 'supplier_balances' && scope?.on_account ? '#/receivings/' : '#/purchaseorders/';
                        $('<a>').attr('href',target+orderId).text(value).appendTo(cell);
                        if(view.paymentRows?.[index]===true)supplierPayment(cell,orderId,scope,card,view);
                    } else if (column === 0 && typeof itemId === 'string' && /^[a-f0-9]{24}$/i.test(itemId)) {
                        $('<a>').attr('href', '#/items/' + itemId).text(value).appendTo(cell);
                        if (nameReports.has(intent) && view.itemEditor === true && access.cloud && !changingAccess && ['ask','auto'].includes(access.mode)) {
                            const actions = $('<div class="assist-record-actions">').appendTo(cell);
                            recordLink(actions, '#/items/' + itemId + '/edit', i18n.t('lang_edit_item', 'Edit item')).attr('data-catalog-edit','');
                        }
                    } else if (column===view.percentageColumn && Number.isFinite(value)) {
                        cell.text(column===view.chartColumn ? shareLabel(index,value) : value+'%');
                    } else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
                        $('<time>').attr('datetime',value).text(value).appendTo(cell);
                    } else {
                        cell.text(moneyCell(value,column)??stockLabel(value));
                        customerSales?.bar(cell,index,column);
                        const peak=expensePeaks.get(row[1]);
                        if(peak && expenseColumns.includes(column) && Number(value)>=0){
                            const track=$('<span class="assist-sales-track" aria-hidden="true">').appendTo(cell);
                            $('<span>').css('width',100*Number(value)/peak+'%')
                                .toggleClass('assist-expense-baseline',column!==3).appendTo(track);
                        }
                        if (drafts && column===2 && typeof value==='string' && value.trim()) draftActions(cell,value,row[0],index);
                    }
                });
            }
        }
        if (chartable || grouped) {
            const modes=grouped ? [['Compare','grouped']] : [[composition ? i18n.t('lang_donut_chart','Donut') : canShade ? i18n.t('lang_line_chart','Line') : i18n.t('lang_chart','Chart'), true]];
            if(pie) modes.push(['Pie','pie']);
            if(canShade) modes.push([i18n.t('lang_area_chart','Area'),'area']);
            if(canScatter) modes.push([i18n.t('lang_scatter_chart','Scatter'),'scatter']);
            if(ranking) modes.push(['Pareto','pareto']);
            if(bridge) modes.push(['Waterfall','waterfall']);
            if(hourly) modes.push(['Heatmap','hourly'],['Weekdays','weekdays']);
            if(calendar) modes.push(['Calendar','calendar']);
            if(comparable)modes.push([i18n.t('lang_compare','Compare'),'compare']);
            modes.push([i18n.t('lang_table','Table'),false]);
            for (const [label, chart] of modes) {
                const display=chart===true?'chart':chart===false?'table':chart;
                $('<button type="button">').text(label).attr('data-display',display).data('chart',chart)
                    .appendTo(controls).on('click',()=>{
                        const sourceRow=pane.data('sourceRow');
                        if(chart==='compare' && comparable){
                            const i=ranking ? sourceRow : pane.data('trendSelection');
                            if(Number.isInteger(i) && i>=0 && i<view.rows.length && !pair?.includes(i))
                                pair=ranking ? [i,i===0?1:0] : [i===0?1:i-1,i];
                        }
                        if(chart===false && Number.isInteger(sourceRow) && matches.includes(sourceRow))
                            return inspectReportRow(sourceRow);
                        if(chart===false && pane.find('.assist-stack-list').length)
                            return inspectReportRow(pane.data('stackSelection'));
                        if(chart===false && pane.find('.assist-trend-nav').length){
                            // The point index is the original row, even when amounts coincide.
                            // Missing periods and the forecast diamond have no recorded row.
                            const point=pane.data('trendSelection');
                            if(Number.isInteger(point) && point>=0 && point<view.rows.length)
                                return inspectReportRow(point);
                            if(showPage)return showPage(0);
                        }
                        draw(chart);
                    });
            }
        }
        // Render only the requested view. Subsequent pager actions open the table.
        const preferredChart=ranking && view.ranking.preferPareto===true ? 'pareto' :
            calendar && (view.calendar.preferred===true || view.rows.length>31) ? 'calendar' : null;
        if (searchable || (paginate && view.rows.length > pageSize)) {
            const nav = $('<div class="assist-record-actions" role="group">').attr('aria-label', view.title + ' pages').appendTo(card);
            pages=nav;
            const previous = $('<button type="button">').text(i18n.t('lang_previous', 'Previous')).appendTo(nav);
            const range = $('<span role="status">').appendTo(nav);
            const next = $('<button type="button">').text(i18n.t('lang_next', 'Next')).appendTo(nav);
            if (searchable) {
                const search = $('<input type="search">').attr({'aria-label':'Search '+view.title,placeholder:directory?'Search tasks':supplierReport?'Search':'Search this report'}).appendTo(toolbar);
                range.appendTo(toolbar);
                let taskType='all';
                if(directory && view.rows.some(row=>row[0]==='Report') && view.rows.some(row=>row[0]!=='Report')){
                    const types=$('<div class="assist-task-types" role="group" aria-label="Task type" data-t-aria-label="lang_task_type">').insertBefore(toolbar);
                    for(const [key,label] of [['all','All'],['actions','Actions'],['reports','Reports']]){
                        const button=$('<button type="button">').text(label).attr('aria-pressed',String(key===taskType)).appendTo(types);
                        button.on('click',()=>{
                            taskType=key;
                            types.children().attr('aria-pressed','false');
                            button.attr('aria-pressed','true');
                            search.trigger('input');
                        });
                    }
                }
                if(priceSearch){
                    search.attr('placeholder', i18n.t('lang_product_sku_or_supplier', 'Product, SKU or supplier'));
                    if(Number.isSafeInteger(view.totalRows) && view.totalRows>view.rows.length && scope?.signature){
                        const box=$('<div class="assist-price-preview assist-record-actions">').insertBefore(toolbar);
                        const status=$('<span role="status">').text('Searching '+view.rows.length+' of '+view.totalRows+' rows.').appendTo(box);
                        const load=$('<button type="button">').text('Load all '+view.totalRows+' rows').appendTo(box);
                        const current=()=>generation===scopeRevision && card[0].isConnected &&
                            scope.branch_id===String(PosnicPro.local.get('branch_id_set'));
                        load.on('click',async()=>{
                            if(load.prop('disabled') || load.attr('aria-busy')==='true' || !current())return;
                            load.attr({'aria-busy':'true','aria-disabled':'true'});
                            status.text('Checking purchase prices…');
                            try{
                                const data=await request('reports/supplier-prices',{report_branch:scope.branch_id,product:scope.product,
                                    intent,period:report.period,signature:scope.signature,monthly:view.monthly===true});
                                if(!current())return;
                                if(!Array.isArray(data?.rows) || data.rows.length!==view.totalRows ||
                                    JSON.stringify(data.columns)!==JSON.stringify(view.columns) ||
                                    !data.rows.every(row=>Array.isArray(row)&&row.length===view.columns.length) ||
                                    JSON.stringify(data.rows.slice(0,view.rows.length))!==JSON.stringify(view.rows))
                                    throw Error('Supplier prices changed');
                                const restore=document.activeElement===load[0];
                                view={...view,rows:data.rows};
                                allRows=view.rows.map((_,i)=>i);
                                card.children('.assist-report-note').text(view.fullNote||'');
                                load.remove();
                                status.text('Searching all '+view.rows.length+' rows.');
                                search.trigger('input');
                                if(restore)search.trigger('focus');
                            }catch(error){
                                if(!current())return;
                                if(withdrawReport(reportViews.get(report),error))return;
                                const stale=/supplier prices changed/i.test(error?.message||'');
                                status.text(stale?'Prices changed. Run the report again. Only the original preview is shown.':
                                    'Could not load all prices. Only the original preview is shown.');
                                if(stale && document.activeElement===load[0])search.trigger('focus');
                                load.removeAttr('aria-busy aria-disabled').prop('disabled',stale);
                            }
                        });
                    }
                }
                let accountCurrency='';
                if(expensePeaks.size || ['open_accounts','payable_ageing','receivable_ageing'].includes(intent)){
                    const codes=new Set(view.rows.map(row=>row[1]));
                    if(codes.size>1){
                        const group=$('<div class="assist-currency-filter assist-display-options" role="group" aria-label="Balance currency" data-t-aria-label="lang_balance_currency">').insertBefore(toolbar);
                        if(expensePeaks.size)group.attr('aria-label','Expense currency');
                        for(const code of ['',...codes]){
                            $('<button type="button">').text(code||'All currencies').attr('aria-pressed',String(!code)).appendTo(group).on('click',function(){
                                accountCurrency=code;
                                group.children().attr('aria-pressed','false');
                                $(this).attr('aria-pressed','true');
                                search.trigger('input');
                            });
                        }
                    }
                }
                let registerFilter='';
                const sessionStatus=intent==='open_registers'||intent==='stale_registers';
                if(sessionStatus||['register_variance','tender_reconciliation'].includes(intent)){
                    const group=$('<div class="assist-display-options" role="group" aria-label="Register results" data-t-aria-label="lang_register_results">').insertBefore(toolbar);
                    const openLabel=intent==='open_registers'?'Open':'Open '+(report?.scope?.hours||24)+'h+';
                    for(const label of sessionStatus?['All',openLabel,'Check records']:['All','Differences','Unverified','Balanced']){
                        $('<button type="button">').text(label).attr('aria-pressed',String(label==='All')).appendTo(group).on('click',function(){
                            registerFilter=label==='All'?'':label;
                            group.children().attr('aria-pressed','false');
                            $(this).attr('aria-pressed','true');
                            search.trigger('input');
                        });
                    }
                }
                if(detail){
                    deliveryState=$('<select class="assist-delivery-state" aria-label="Delivery status" data-t-aria-label="lang_delivery_status">').prependTo(toolbar);
                    $('<option value="" data-t="lang_all_statuses">All statuses</option>').appendTo(deliveryState);
                    for(const state of new Set(view.rows.map(row=>row[4])))
                        $('<option>').val(state).text(state).appendTo(deliveryState);
                    deliveryState.on('change',()=>search.trigger('input'));
                }
                if(detail && views[0].rows.length>1){
                    supplierSelect=$('<select class="assist-delivery-supplier" aria-label="Filter delivery records by supplier" data-t-aria-label="lang_filter_delivery_records_by_supplier">').prependTo(toolbar);
                    $('<option value="" data-t="lang_all_suppliers">All suppliers</option>').appendTo(supplierSelect);
                    views[0].rows.forEach((row,i)=>$('<option>').val(String(i)).text(row[0]).appendTo(supplierSelect));
                    supplierSelect.on('change',()=>search.trigger('input'));
                }
                const catalog=pricing || (intent==='stock_valuation' && view.valuation);
                let excluded=0, totals, updateSelection, sortRows;
                if(catalog){
                    const generation=scopeRevision;
                    const current=()=>generation===scopeRevision && card[0].isConnected &&
                        report.catalog_branch===String(PosnicPro.local.get('branch_id_set'));
                    const box=$('<div class="assist-valuation">').insertBefore(toolbar);
                    const status=$('<div role="status">').appendTo(box);
                    const group=$('<div class="assist-display-options" role="group">').attr('aria-label',pricing?'Pricing filters':'Valuation filters').appendTo(box);
                    const filters=pricing?[[0,'All'],[1,'Suggested increases'],[2,'Needs review']]:
                        [[0,'All'],[5,'Missing cost value'],[6,'Missing retail value']];
                    for(const [column,label] of filters){
                        $('<button type="button">').text(label).attr({'data-column':column,'aria-pressed':String(!column)})
                            .appendTo(group).on('click',function(){
                                excluded=column;
                                group.children().attr('aria-pressed','false');
                                $(this).attr('aria-pressed','true');
                                search.trigger('input');
                            });
                    }
                    if(view.sortControl)sortRows=tableSort(box,view.sortControl,view.columns,()=>search.trigger('input'));
                    totals=$('<output>').appendTo(box);
                    const filtered=$('<div class="assist-record-actions" hidden>').appendTo(box);
                    downloadButton(filtered,report.catalog_branch,async active=>{
                        // The preview is ranked. Catalog pages arrive in ID order.
                        // Validate the complete snapshot before saving any matching rows.
                        const selection=matches;
                        const wanted=new Map(selection.map((i,order)=>[view.itemIds[i],order]));
                        if(!wanted.size || wanted.size!==selection.length || view.rows.length!==catalog.count)
                            throw Error('Load the full report before exporting.');
                        const parts=['\uFEFF',csvRow(view.columns)];
                        const valid=()=>active() && current() && selection===matches;
                        const checked=await exportCatalog(report,valid,page=>{
                            if(page.itemIds?.length!==page.rows.length || JSON.stringify(page.columns)!==JSON.stringify(view.columns))
                                throw Error('Run the report again.');
                            page.rows.forEach((row,i)=>{
                                const order=wanted.get(page.itemIds[i]);
                                if(order===undefined)return;
                                wanted.delete(page.itemIds[i]);
                                if(JSON.stringify(row)!==JSON.stringify(view.rows[selection[order]]))
                                    throw Error('Products changed. Refresh the report before downloading.');
                                parts[order+2]=csvRow(row);
                            });
                        });
                        if(!valid())throw Error('The filter or sort order changed. Download the new selection.');
                        if(checked!==catalog.count || wanted.size)throw Error('Run the report again.');
                        await active.saveCsv(parts,intent+'_filtered');
                        return selection.length;
                    },'Download filtered CSV');
                    updateSelection=(show,sorted)=>{
                        filtered.prop('hidden',!show || view.rows.length!==catalog.count);
                        filtered.find('[role=status]').empty();
                        filtered.find('button').text((sorted?'Download sorted CSV (':'Download filtered CSV (')+matches.length+')');
                    };
                    if(catalog.count>view.rows.length){
                        box.attr('data-state','preview');
                        search.attr('placeholder', i18n.t('lang_search_preview', 'Search preview'));
                        status.text('Filtering '+view.rows.length+' of '+catalog.count+' products.');
                        const load=$('<button type="button" class="assist-load-stock">').text('Load all '+catalog.count+' products').prependTo(group);
                        load.on('click',async()=>{
                            if(load.prop('disabled')||load.attr('aria-busy')==='true'||!current())return;
                            load.attr({'aria-busy':'true','aria-disabled':'true'});
                            const rows=[],itemIds=[];
                            try{
                                await exportCatalog(report,current,page=>{
                                    if(page.itemIds?.length!==page.rows.length || JSON.stringify(page.columns)!==JSON.stringify(view.columns))
                                        throw Error('Run the report again.');
                                    rows.push(...page.rows);
                                    itemIds.push(...page.itemIds);
                                    status.text('Checked '+rows.length+' of '+catalog.count+' products…');
                                });
                                if(!current())return;
                                if(rows.length!==catalog.count)throw Error('Run the report again.');
                                view={...view,rows,itemIds};
                                allRows=rows.map((_,i)=>i);
                                card.find('.assist-report-note').text(catalog.fullNote);
                                load.remove();
                                status.text('All '+rows.length+' products loaded.');
                                box.attr('data-state','complete');
                                search.attr('placeholder', i18n.t('lang_search_this_report', 'Search this report')).trigger('input').trigger('focus');
                            }catch(error){
                                if(!current())return;
                                if(withdrawReport(reportViews.get(report),error))return;
                                const stale=error.message.startsWith(pricing?'Prices changed':'Inventory changed');
                                const message=stale?(pricing?'Prices changed. Run the pricing review again.':'Inventory changed. Run the valuation again.'):
                                    !window.crypto?.subtle?error.message:i18n.t('lang_unable_to_load_all_products_try_again', 'Unable to load all products. Try again.');
                                status.text(message+' Showing the original preview.');
                                box.attr('data-state',stale?'stale':'preview');
                                load.prop('disabled',stale);
                            }finally{load.removeAttr('aria-busy aria-disabled');}
                        });
                    }
                }
                let subset = 'all';
                const count = view.proposedCount;
                if (Number.isInteger(count) && count > 0 && count < view.rows.length) {
                    const group = $('<div class="assist-display-options assist-review-filter" role="group" aria-label="Filter assignments" data-t-aria-label="lang_filter_assignments">').insertBefore(toolbar);
                    for (const [key,label] of [['all','All'],['proposed','Proposed ('+count+')'],['skipped','Unchanged ('+(view.rows.length-count)+')']]) {
                        $('<button type="button">').text(label).attr('aria-pressed',String(key==='all')).appendTo(group).on('click',function(){
                            subset=key;
                            group.children().attr('aria-pressed','false');
                            $(this).attr('aria-pressed','true');
                            search.trigger('input');
                        });
                    }
                }
                search.on('keydown',event => {
                    if (event.originalEvent?.isComposing) return;
                    if (event.key==='Escape' && search.val()) {
                        event.preventDefault();
                        event.stopPropagation();
                        search.val('').trigger('input');
                    }
                });
                search.on('input', () => {
                    const terms = String(search.val()).trim().toLocaleLowerCase().split(/\s+/);
                    const supplier=supplierSelect?.val(),state=deliveryState?.val();
                    matches = allRows.filter(i => {
                        if(directory && taskType!=='all' && (view.rows[i][0]==='Report')!==(taskType==='reports'))return false;
                        if(accountCurrency && view.rows[i][1]!==accountCurrency)return false;
                        if(registerFilter){
                            const result=view.rows[i][3];
                            const category=sessionStatus?view.rows[i][2]:result==='Balanced'?result:/^(Over|Short) /.test(result)?'Differences':'Unverified';
                            if(category!==registerFilter)return false;
                        }
                        if(supplier && String(view.supplierGroups[i])!==supplier)return false;
                        if(state && view.rows[i][4]!==state)return false;
                        if(excluded && (pricing ? (view.rows[i][7]==='Review increase')!==(excluded===1) : view.rows[i][excluded]!=='—'))return false;
                        if (customerSales && !customerSales.includes(i))return false;
                        if ((subset==='proposed' && i>=count) || (subset==='skipped' && i<count)) return false;
                        const content = view.rows[i].join(' ').toLocaleLowerCase();
                        return terms.every(term => content.includes(term));
                    });
                    if(totals){
                        const amount=column=>{
                            let sum=0n,known=0;
                            for(const i of matches){
                                const value=view.rows[i][column];
                                if(value==='—')continue;
                                sum+=BigInt(value.replace('.',''));
                                known++;
                            }
                            if(!known)return 'Unavailable';
                            const {currency,digits}=catalog;
                            const raw=String(sum).padStart(digits+1,'0');
                            return currency+' '+(digits?raw.slice(0,-digits)+'.'+raw.slice(-digits):raw)+' ('+known+'/'+matches.length+')';
                        };
                        totals.empty();
                        const sorted=sortRows?.(matches,view.rows);
                        const show=matches.length>0 && Boolean(excluded || terms.some(Boolean));
                        updateSelection(show || (sorted && matches.length),sorted);
                        if(show && pricing){
                            const offers=matches.filter(i=>view.rows[i][7]==='Review increase').length;
                            totals.text('Suggested increases · '+offers+'    /    Needs review · '+(matches.length-offers));
                        }else if(show){
                            for(const [label,column] of [['Matched cost',5],['Matched retail',6]])
                                $('<span>').text(label+' · '+amount(column)).appendTo(totals);
                        }
                    }
                    go(0);
                    // Keep the search field and a single matching product together in short panels.
                    if(view.layout==='stockPlanning' && matches.length===1 && search.is(':focus')){
                        const row=pane.find('tbody tr')[0];
                        if(!row)return;
                        const area=feed[0].getBoundingClientRect();
                        const top=search[0].getBoundingClientRect().top;
                        const bottom=row.getBoundingClientRect().bottom;
                        const shift=Math.min(top-area.top-6,bottom-area.bottom+6);
                        if(shift>0)feed[0].scrollTop+=shift;
                    }
                });
                nav.addClass('assist-table-pages');
            }
            function go(start,chart=false) {
                const pagerFocused = document.activeElement;
                offset = start;
                customerSales?.update(matches);
                range.text(matches.length ? (offset + 1) + '–' + Math.min(offset + pageSize, matches.length) + ' of ' + matches.length : '0 results');
                previous.prop('disabled', offset === 0);
                next.prop('disabled', offset + pageSize >= matches.length);
                draw(chart);
                // Keep keyboard navigation inside the report at either boundary.
                if (pagerFocused === next[0] && next[0].disabled && !previous[0].disabled) previous[0].focus();
                if (pagerFocused === previous[0] && previous[0].disabled && !next[0].disabled) next[0].focus();
            }
            showPage=go;
            function turnPage(start) {
                go(start);
                // Scroll only the workspace, preserving the chat and pager focus.
                const body = pane.closest('.assist-report-body')[0];
                const table = pane.find('table')[0];
                if (body && table) {
                    body.scrollTop += table.getBoundingClientRect().top - body.getBoundingClientRect().top;
                }
            }
            previous.on('click', () => turnPage(offset - pageSize));
            next.on('click', () => turnPage(offset + pageSize));
            go(0,preferredChart || false);
        } else {
            draw(preferredChart || (hourly?'hourly':chartable));
        }
        if(supplierReport)filteredReports.set(view,{card,select:supplierSelect,state:deliveryState,indices:()=>matches.slice()});
        if((report?.action?.source==='demand' && view.layout==='stockPlanning') ||
            (report && ['order_match','order_exceptions'].includes(intent))){
            filteredReports.set(report,{card,indices:()=>matches.slice()});
        }
        if(view.layout==='stockPlanning' && report?.period==='reorder_planning' && scope?.branch_id &&
            Number.isSafeInteger(scope.product_count) && scope.product_count>0 && view.rows.length &&
            scope.planning_export?.count===scope.product_count){
            const actions=$('<div class="assist-record-actions assist-stock-export">').appendTo(card);
            downloadButton(actions,scope.branch_id,async current=>{
                const data=await request('reports/stock-planning',{
                    intent,report_branch:scope.branch_id,from:scope.from,to:scope.to,
                    lookback_days:scope.lookback_days,coverage_days:scope.coverage_days,
                    within_horizon:scope.within_horizon===true,planning_export:scope.planning_export
                });
                if(!current())return;
                if(data?.report_branch!==scope.branch_id || !Array.isArray(data.rows) ||
                    data.rows.length!==scope.product_count || JSON.stringify(data.columns)!==JSON.stringify(view.columns) ||
                    JSON.stringify(data.rows.slice(0,view.rows.length))!==JSON.stringify(view.rows) ||
                    !data.rows.every(row=>Array.isArray(row) && row.length===view.columns.length &&
                        row.every(x=>typeof x==='string' || Number.isFinite(x))))
                    throw new Error('Stock or sales changed. Run the report again before exporting.');
                const bytes=new TextEncoder().encode(JSON.stringify([data.columns,data.rows]));
                const hash=await window.crypto.subtle.digest('SHA-256',bytes);
                if(Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')!==scope.planning_export.digest)
                    throw Error('Stock planning changed. Run the report again before exporting.');
                if(!current())return 0;
                await current.saveCsv(['\uFEFF',csvRow(data.columns),...data.rows.map(row=>csvRow(row))],intent+'-'+reportPeriod(scope));
                return data.rows.length;
            });
        }
        if(hourly && intent==='busy_hours' && scope?.branch_id){
            const actions=$('<div class="assist-record-actions assist-hour-export">').appendTo(card);
            downloadButton(actions,scope.branch_id,async current=>{
                if(!current()||!validHourlyMatrix(view))return 0;
                const details=checkoutDetails(view);
                const zone=scope.timezone||'local time';
                const heading=['Local hour ('+zone+')',...checkoutColumns.slice(1)];
                await current.saveCsv(['\uFEFF',csvRow(heading),...details.map(csvRow)],'checkouts-by-weekday-'+reportPeriod(scope));
                return details.length;
            },'Download weekday CSV');
        }
        if(intent==='weekday_sales' && view.timeAxis==='dayGroups' && scope?.branch_id && view.rows.length){
            const actions=$('<div class="assist-record-actions assist-calendar-export">').appendTo(card);
            downloadButton(actions,scope.branch_id,async current=>{
                if(!current())return 0;
                const lines=view.rows.map(row=>csvRow(row));
                await current.saveCsv(['\uFEFF',csvRow(view.columns),...lines],view.title+'-'+view.calendarDates.join('-'));
                return lines.length;
            },'Download comparison CSV');
        }
        if(calendar && intent==='daily_sales' && scope?.branch_id){
            const actions=$('<div class="assist-record-actions assist-calendar-export">').appendTo(card);
            downloadButton(actions,scope.branch_id,async current=>{
                if(!current())return 0;
                const lines=view.rows.map(row=>csvRow(row));
                await current.saveCsv(['\uFEFF',csvRow(view.columns),...lines],view.title+'-'+view.calendar.from+'-'+view.calendar.to);
                return lines.length;
            },'Download daily CSV');
        }
        if (typeof view.note === 'string') $('<p class="assist-report-note">').text(view.note).appendTo(card);
        return card;
    }
    function deliveryForm(reply,instruction){
        const revision=turn,generation=scopeRevision;
        const card=$('<section class="assist-delivery" aria-label="Supplier delivery" data-t-aria-label="lang_supplier_delivery">').appendTo(feed);
        const current=()=>generation===scopeRevision && revision===turn && card[0].isConnected &&
            String(PosnicPro.local.get('branch_id_set'))===reply.scope.branch_id && access.mode!=='read' && !changingAccess;
        const actions=host=>$('<div class="assist-record-actions">').appendTo(host);
        const button=(host,text,fn)=>$('<button type="button">').text(text).on('click',fn).appendTo(host);
        const validChoices=reply.deliveries.length<=25 && reply.deliveries.every(d=>
            typeof d?.id==='string' && /^[a-f0-9]{24}$/.test(d.id) &&
            typeof d.signature==='string' && /^[a-f0-9]{64}$/.test(d.signature) &&
            typeof d.reference==='string' && d.reference.trim() && typeof d.supplier==='string' && d.supplier.trim()) &&
            new Set(reply.deliveries.map(d=>d.id)).size===reply.deliveries.length;
        let selected=0;
        function choose(){
            card.empty();
            $('<div>').text(validChoices?instruction:'Check the open purchases in Purchases before receiving.').appendTo(card);
            if(validChoices && reply.deliveries.length && current()){
                const select=$('<select aria-label="Open purchase" data-t-aria-label="lang_open_purchase">').appendTo(card);
                reply.deliveries.forEach((d,i)=>$('<option>').val(i).text(d.reference+' · '+d.supplier).appendTo(select));
                select.val(String(selected)).on('change',()=>{selected=Number(select.val());});
                if($.fn.select2){
                    const picker=select.wrap('<div class="assist-open-purchase">').parent();
                    select.select2({width:'100%',minimumResultsForSearch:0,dropdownParent:picker});
                    const trigger=picker.find('[role=combobox]').attr('aria-label',select.attr('aria-label'));
                    // Select2 can refocus the closed trigger after a quick Escape and reopen.
                    trigger.on('focus',()=>{
                        if(trigger.attr('aria-expanded')==='true')picker.find('.select2-search__field').trigger('focus');
                    });
                    // The dropdown is inline. Select2's overlay scroll lock can survive
                    // closing when a filter shrinks the feed below its scroll height.
                    const unlock=()=>feed.off('scroll.select2.'+select.data('select2').id);
                    select.on('select2:close',unlock).on('select2:open',()=>{
                        unlock();
                        const field=picker.find('.select2-search__field');
                        field.attr('aria-label',i18n.t('lang_search','Search')+' · '+select.attr('aria-label'));
                        field.off('keydown.delivery').on('keydown.delivery',event=>{
                            if(event.key==='Escape')event.stopPropagation();
                        }).trigger('focus');
                    });
                }
                button(actions(card),'Enter received quantities',async function(){
                    if(!current())return;
                    const choice=reply.deliveries[selected];
                    if(select.data('select2'))select.select2('destroy');
                    select.prop('disabled',true);
                    this.disabled=true;
                    try{
                        const data=await request('deliveries/review',choice);
                        if(!current())return;
                        if(data?.reference!==choice.reference || (data.supplier||'Unknown supplier')!==choice.supplier ||
                            !Array.isArray(data.pending) || !data.pending.length || data.pending.length>100 ||
                            !data.pending.every(p=>typeof p?.item_id==='string' && /^[a-f0-9]{24}$/i.test(p.item_id) &&
                                typeof p.name==='string' && p.name.trim() && typeof p.sku==='string' &&
                                Number.isFinite(p.remaining) && p.remaining>0 && Number.isSafeInteger(Math.round(p.remaining*1000)) &&
                                Math.round(p.remaining*1000)/1000===p.remaining) ||
                            new Set(data.pending.map(p=>p.item_id)).size!==data.pending.length)
                            throw Error('Check the purchase and its outstanding quantities in Purchases.');
                        edit(choice,data);
                    }catch(e){if(current()){choose();line(e.message);}}
                });
            }
            recordLink(actions(card),'#/receivings','Open Purchases');
        }
        function edit(choice,data,values=[]){
            card.empty();
            $('<strong>').text(data.reference+' · '+data.supplier).appendTo(card);
            const form=$('<form class="assist-supplier-payment" aria-label="Receive goods" data-t-aria-label="lang_receive_goods">').appendTo(card);
            $('<small>').text(i18n.t('lang_leave_items_that_did_not_arrive_blank', 'Leave items that did not arrive blank.')).appendTo(form);
            const fields=data.pending.map((p,i)=>{
                const label=$('<label>').text(p.name+' · '+p.sku+' · '+p.remaining+' pending').appendTo(form);
                return $('<input inputmode="decimal" autocomplete="off" maxlength="13" placeholder="Quantity received" data-t-placeholder="lang_quantity_received">')
                    .val(values[i]||'').appendTo(label);
            });
            const status=$('<div role="status">').appendTo(form);
            const row=actions(form);
            const review=$('<button type="submit">').text(i18n.t('lang_review_delivery', 'Review delivery')).appendTo(row);
            button(row,'Cancel',choose);
            fields[0].trigger('focus');
            fields.forEach(field=>field.on('input',()=>status.empty()));
            form.on('submit',async e=>{
                e.preventDefault();
                if(!current()||review.prop('disabled'))return;
                const entered=fields.map(field=>field.val().trim().replace(',','.'));
                const invalid=entered.findIndex((value,i)=>value && (!/^\d{1,9}(?:\.\d{1,3})?$/.test(value) ||
                    Number(value)<=0 || Number(value)>data.pending[i].remaining));
                if(invalid>=0 || !entered.some(Boolean)){
                    status.text(invalid>=0?'Enter a positive quantity up to the pending amount, with at most three decimal places.':'Enter at least one received quantity.');
                    fields[Math.max(0,invalid)].trigger('focus');
                    return;
                }
                status.empty();
                const lines=data.pending.map((p,i)=>({item_id:p.item_id,qty:entered[i]})).filter(l=>l.qty);
                review.prop('disabled',true);
                try{
                    const preview=await request('deliveries/review',{...choice,lines});
                    if(!current()||!form[0].isConnected)return;
                    if(preview?.reference!==data.reference || preview.supplier!==data.supplier || typeof preview.token!=='string' || !preview.token.trim() ||
                        !Array.isArray(preview.items) || !lines.length || preview.items.length!==lines.length ||
                        !preview.items.every((item,i)=>{
                            const original=data.pending.find(p=>p.item_id===lines[i].item_id);
                            return item?.item_id===original.item_id && item.name===original.name && item.sku===original.sku &&
                                item.remaining===original.remaining && item.qty===Number(lines[i].qty) && item.qty>0 && item.qty<=original.remaining;
                        }))throw Error('The review does not match your entries. Reopen the purchase to check the quantities.');
                    form.empty().append($('<small>').text(i18n.t('lang_confirm_the_quantities_physically_received', 'Confirm the quantities physically received. Stock will increase immediately.')));
                    preview.items.forEach(p=>$('<div>').text(p.name+' · '+p.sku+' × '+p.qty).appendTo(form));
                    const controls=actions(form);
                    approvalButton(controls,'Confirm delivery',revision,async()=>{
                        if(!current())return;
                        controls.find('button').prop('disabled',true);
                        form.find('small').remove();
                        try{
                            const body={token:preview.token};
                            const expected=preview.items.length===data.pending.length && preview.items.every(i=>i.qty===i.remaining)?'Received':'Partial';
                            try{
                                await request('deliveries/confirm',body);
                            }catch(error){
                                if(error.status>=400 && error.status<500 && error.status!==408)throw error;
                            }
                            if(!current())return;
                            // Reconcile the signed receipt and every stock movement, even after HTTP success.
                            const result=await request('deliveries/status',body);
                            if(!current())return;
                            if(result?.verified!==true || result.receiving_status!==expected)throw Error();
                            controls.empty();
                            $('<strong role="status">').text(result.receiving_status==='Partial'?'Partial delivery recorded. Remaining items stay open.':'Delivery complete.').appendTo(form);
                        }catch(e){
                            if(!current())return;
                            controls.empty();
                            $('<div role="alert">').text(i18n.t('lang_unable_to_verify_delivery_check_purchases', 'Unable to verify delivery. Check Purchases before trying again.')).appendTo(form);
                        }
                        recordLink(actions(form),'#/receivings','Open Purchases');
                    });
                    button(controls,'Edit',()=>edit(choice,data,entered));
                    button(controls,'Cancel',choose);
                }catch(err){
                    if(!current()||!form[0].isConnected)return;
                    review.prop('disabled',false);
                    status.text(err.message);
                    review.trigger('focus');
                    row[0].scrollIntoView({block:'nearest'});
                }
            });
        }
        choose();
    }

    // Validate the whole reply before showing its prose, cards or combined CSV.
    // A missing bound must never be coerced to a zero or an empty string.
    // Profit charts, headline amounts and CSV share one pair of period balances per currency.
    // Business reviews present a formatted table first. Normalize its signed
    // changes before using the same balance checks as the profit drill-down.
    function consistentReview(reply) {
        const pairs=[], seen=new Set();
        const views=reply.presentations;
        for(let i=0;i<views.length;i++){
            const table=views[i];
            if(reply.intent==='business_health' && table?.snapshot_at && !table.waterfall &&
                table.layout!=='performanceReview' && table.snapshot_at===reply.snapshot_at)continue;
            if(table?.layout!=='performanceReview' || table.version!==1 || !table.currency ||
                seen.has(table.currency) || !Array.isArray(table.rows) || !Array.isArray(table.columns) ||
                table.columns.length!==4 || !table.rows.every(r=>Array.isArray(r) && r.length===4))return false;
            seen.add(table.currency);
            const byName=new Map(table.rows.map(row=>[row[0],row]));
            if(byName.size!==table.rows.length || table.stats?.[0]?.[1]!==byName.get('Sales before tax')?.[2])return false;
            if(!byName.has('Net profit')){
                if(!table.warning || table.stats?.[1]?.[1]!=='Unavailable')return false;
                continue;
            }
            const chart=views[++i], digits=chart?.currencyDigits;
            if(!Number.isInteger(digits) || digits<0 || digits>4 || table.stats?.[1]?.[1]!==byName.get('Net profit')[2])return false;
            const rows=[];
            for(const label of ['Sales before tax','Cost of goods','Damaged returns','Operating expenses','Net profit']){
                const row=byName.get(label);
                if(!row && ['Damaged returns','Operating expenses'].includes(label))continue;
                if(!row)return false;
                const [before,after,change]=row.slice(1).map(Number);
                if(row[1]!==before.toFixed(digits) || row[2]!==after.toFixed(digits) ||
                    row[3]!==((change>0?'+':'')+change.toFixed(digits)))return false;
                const name=label==='Sales before tax'?'Revenue':label==='Cost of goods'?'Goods cost':label;
                rows.push([name,before,after,label==='Net profit'||label==='Sales before tax'?change:-change]);
            }
            const stats=rows.at(-1).slice(1).map((value,n)=>[table.columns[n+1],value.toFixed(digits)]);
            pairs.push({...chart,stats},{...table,rows,layout:'profitReconciliation',groupColumns:[1,2],currencyDigits:digits});
        }
        return !pairs.length || consistentProfit({presentations:pairs,scope:reply.scope,explain_profit:true},true);
    }

    function consistentProfit(reply,review=false){
        const views=reply.presentations;
        if(['business_review','business_health'].includes(reply.intent) && Array.isArray(views))
            return consistentReview(reply);
        if(!reply.explain_profit && !(Array.isArray(views) && views.some(v=>v?.layout==='profitReconciliation')))return true;
        if(views==null || (Array.isArray(views) && !views.length))return !reply.presentation;
        if(!Array.isArray(views) || views.length%2)return false;
        const dates=['previous_from','previous_to','from','to'].map(k=>Date.parse(reply.scope?.[k]));
        if(!dates.every(Number.isFinite) || dates[0]>dates[1] || dates[1]>=dates[2] || dates[2]>dates[3])return false;
        const currencies=new Set();
        for(let i=0;i<views.length;i+=2){
            const chart=views[i],table=views[i+1],bridge=chart?.waterfall,digits=table?.currencyDigits;
            if(!bridge || chart.version!==1 || table?.version!==1 || table.layout!=='profitReconciliation' ||
                chart.chartColumn!==1 || table.groupColumns?.[0]!==1 || table.groupColumns?.[1]!==2 ||
                !Array.isArray(table.groupColumns) || table.groupColumns.length!==2 ||
                !Number.isInteger(digits) || digits<0 || digits>4 || chart.currencyDigits!==digits ||
                typeof bridge.unit!=='string' || !bridge.unit.trim() || bridge.unit!==table.currency || currencies.has(bridge.unit) ||
                !Array.isArray(chart.rows) || ![2,3,4].includes(chart.rows.length) || !Array.isArray(table.rows) ||
                table.rows.length!==chart.rows.length+1 || !Array.isArray(chart.stats) ||
                ![chart,table].every((v,n)=>typeof v.title==='string' && Array.isArray(v.columns) &&
                    v.columns.length===(n?4:2) && v.columns.every(s=>typeof s==='string' && s.trim()) &&
                    v.rows.every(row=>Array.isArray(row) && row.length===v.columns.length &&
                        typeof row[0]==='string' && row[0].trim())))return false;
            // A damaged return reduces net profit separately from operating expenses.
            if(chart.rows.length===4 && (table.rows[2][0]!=='Damaged returns' ||
                table.rows[3][0]!=='Operating expenses' || table.rows[4][0]!=='Net profit'))return false;
            currencies.add(bridge.unit);
            const scale=10**digits;
            const minor=n=>{
                if(!Number.isFinite(n))return NaN;
                const units=Math.round(n*scale);
                return Number.isSafeInteger(units) && units/scale===n ? units : NaN;
            };
            const total=table.rows.at(-1);
            const balances=[0n,0n];
            for(const [j,row] of table.rows.entries()){
                const [prior,current,impact]=row.slice(1).map(minor);
                if(![prior,current,impact].every(Number.isSafeInteger))return false;
                const sign=j===0 || row===total ? 1 : -1;
                if((current-prior)*sign!==impact)return false;
                if(row===total)break;
                if(row[0]!==chart.rows[j][0] || row[3]!==chart.rows[j][1])return false;
                balances[0]+=BigInt(prior*sign);
                balances[1]+=BigInt(current*sign);
            }
            if(total[1]!==bridge.start || total[2]!==bridge.end ||
                !balances.every((n,k)=>n===BigInt(minor(total[k+1]))) ||
                !total.slice(1).every((n,k)=>chart.stats[k]?.[1]===n.toFixed(digits)))return false;
            // Business reviews synthesize a different three-metric summary.
            if(!review && (reply.explain_profit || chart.stats.length>3 || chart.columns[1].startsWith('Profit impact'))){
                const basis=total[0]==='Net profit'?'Net':total[0]==='Gross profit'?'Gross':null;
                if(!basis || (basis==='Gross' && chart.rows.length!==2) ||
                    chart.columns[0]!=='Component' || chart.columns[1]!=='Profit impact ('+bridge.unit+')' ||
                    table.columns.join('|')!=='Component|Previous|Current|Impact' ||
                    chart.stats[0][0]!=='Previous '+total[0].toLowerCase() ||
                    chart.stats[1][0]!=='Current '+total[0].toLowerCase() || chart.stats[2][0]!=='Change')return false;
                if(reply.explain_profit){
                    const labels=['Sales before tax','Cost of goods sold'];
                    if(table.rows[2][0]==='Damaged returns')labels.push('Damaged returns');
                    if(reply.includes_cash_book)labels.push('Operating expenses');
                    if(reply.comparison_metric!==(basis==='Gross'?'gross_profit':'profit') ||
                        labels.length!==chart.rows.length || labels.some((name,i)=>table.rows[i][0]!==name))return false;
                }
                const revenue=table.rows[0];
                if(revenue[1]<=0 || revenue[2]<=0){
                    if(chart.stats.length!==3)return false;
                    continue;
                }
                const margin=k=>{
                    const profit=BigInt(minor(total[k])),sales=BigInt(minor(revenue[k]));
                    const scaled=(profit<0n?-profit:profit)*10000n;
                    const rounded=scaled/sales+((scaled%sales)*2n>=sales?1n:0n);
                    return (profit<0n && rounded?'-':'')+String(rounded/100n)+'.'+String(rounded%100n).padStart(2,'0')+'%';
                };
                if(chart.stats.length!==4 || chart.stats[3]?.[0]!==basis+' margin' ||
                    chart.stats[3][1]!==margin(1)+' → '+margin(2))return false;
            }
        }
        return true;
    }

    function consistentStockAge(reply) {
        if(reply.intent!=='stock_ageing')return true;
        if(reply.presentations!=null)return false;
        if(reply.presentation==null)return true;
        return verifiedAgeBands(reply.presentation);
    }
    function verifiedAgeBands(v) {
        let bands=['0-30 days','31-60 days','61-90 days','91-180 days','181+ days','Unknown age'];
        let olderLabel='Over 180 days';
        if(Array.isArray(v.rows) && v.rows.length===3){
            const match=/^(Up to|Under) ([1-9]\d{0,3}) days?$/.exec(v.rows[0]?.[0]);
            if(!match)return false;
            const duration=match[2]+(match[2]==='1'?' day':' days');
            olderLabel=(match[1]==='Under'?'At least ':'Over ')+duration;
            bands=[match[1]+' '+duration,olderLabel,'Unknown age'];
        }
        const digits=v.currencyDigits, currency=v.currency;
        if(v.version!==1 || v.distribution!==true || v.currencyColumn!==1 ||
            typeof currency!=='string' || !/^[A-Z]{3}$/.test(currency) ||
            !Number.isInteger(digits) || digits<0 || digits>4 ||
            JSON.stringify(v.columns)!==JSON.stringify(['Age','Cost ('+currency+')','Products']) ||
            !Array.isArray(v.rows) || v.rows.length!==bands.length ||
            !Array.isArray(v.stats) || v.stats.length!==4)return false;
        const products=v.stats[1]?.[1];
        if(!Number.isInteger(products) || products<1 || products>5000)return false;
        let total=0n, memberships=0;
        for(const [i,row] of v.rows.entries()){
            if(!Array.isArray(row) || row.length!==3 || (row[0]!==bands[i] && row[0]!==bands[i].replace('-', '\u2013')))return false;
            const [,cost,count]=row;
            if(!Number.isFinite(cost) || cost<0 || cost>Number.MAX_SAFE_INTEGER ||
                !Number.isInteger(count) || count<0 || count>products || (!count && cost!==0))return false;
            const fixed=cost.toFixed(digits);
            if(Number(fixed)!==cost)return false;
            total+=BigInt(fixed.replace('.',''));
            memberships+=count;
        }
        // A product can occupy several bands, but each included product must appear.
        if(memberships<products || total>BigInt(Number.MAX_SAFE_INTEGER) ||
            v.chartColumn!==(total===0n?null:1))return false;
        const amount=String(total).padStart(digits+1,'0');
        const money=currency+' '+(digits?amount.slice(0,-digits)+'.'+amount.slice(-digits):amount);
        return JSON.stringify(v.stats)===JSON.stringify([
            ['Included value',money],['Products',products],
            [olderLabel,currency+' '+v.rows[bands.length-2][1].toFixed(digits)],
            ['Unknown age',currency+' '+v.rows[bands.length-1][1].toFixed(digits)]
        ]);
    }
    // Derive the expected local calendar independently of the returned series.
    function calendarSalesTicks(scope, week) {
        if (!scope?.from || !scope.to || !scope.timezone) return null;
        const start = new Date(scope.from), end = new Date(scope.to);
        if (!(start <= end)) return null;
        let format;
        try {
            format = new Intl.DateTimeFormat('en-GB', {timeZone:scope.timezone,year:'numeric',month:'2-digit',
                day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
        } catch { return null; }
        const local = date => {
            const p = Object.fromEntries(format.formatToParts(date).map(v=>[v.type,Number(v.value)]));
            return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second,date.getUTCMilliseconds());
        };
        const from = local(start), to = local(end), tick = new Date(from);
        tick.setUTCHours(0,0,0,0);
        tick.setUTCDate(week ? tick.getUTCDate()-(tick.getUTCDay()+6)%7 : 1);
        const ticks = [];
        while (+tick <= to) {
            if (ticks.length >= (week ? 52 : 12)) return null;
            const label = tick.toISOString().slice(0,week ? 10 : 7), clipped = +tick < from;
            if (week) tick.setUTCDate(tick.getUTCDate()+7);
            else tick.setUTCMonth(tick.getUTCMonth()+1);
            ticks.push([label,clipped || +tick-1 > to ? i18n.t('lang_partial', 'Partial') : i18n.t('lang_full', 'Full')]);
        }
        return ticks;
    }
    function consistentCalendarSales(reply,views) {
        const week = reply.intent === 'weekly_sales', axis = week ? 'week' : 'month';
        const ticks = calendarSalesTicks(reply.scope,week);
        if (!ticks?.length) return false;
        const partial = ticks.some(t=>t[1]==='Partial'), seen = new Set();
        return views.every(view=>{
            const {currency, currencyDigits:digits,rows,columns,stats} = view || {};
            if (typeof currency !== 'string' || !currency.trim() || seen.has(currency) ||
                !Number.isInteger(digits) || digits<0 || digits>4 || view.version!==1 ||
                view.timeAxis!==axis || view.currencyColumn!==1 || view.chartColumn!==1 ||
                view.scatterColumn!==(partial ? undefined : 2) ||
                (partial && !view.warning?.includes?.('Partial '+axis+'s')) ||
                !Array.isArray(rows) || rows.length!==ticks.length || !Array.isArray(stats) ||
                JSON.stringify(columns)!==JSON.stringify([week?'Week starting':'Month','Sales ('+currency+')','Bills','Period'])) return false;
            seen.add(currency);
            let total=0n, bills=0, peak=0n, full=0;
            const leaders=[];
            for (const [i,row] of rows.entries()) {
                if (!Array.isArray(row) || row.length!==4) return false;
                const [label,value,count,status]=row;
                if (label!==ticks[i][0] || status!==ticks[i][1] || !Number.isSafeInteger(count) || count<0 ||
                    !Number.isFinite(value) || value<0 || value>=1e21 || (!count && value!==0)) return false;
                const fixed=value.toFixed(digits);
                if (Number(fixed)!==value) return false;
                const units=BigInt(fixed.replace('.',''));
                total+=units;
                bills+=count;
                if (status==='Full') {
                    full++;
                    if (units>peak) { peak=units; leaders.length=0; }
                    if (units===peak) leaders.push(label);
                }
            }
            if (!bills || !Number.isSafeInteger(bills) || total>BigInt(Number.MAX_SAFE_INTEGER)) return false;
            const money=units=>{
                const s=String(units).padStart(digits+1,'0');
                return digits ? s.slice(0,-digits)+'.'+s.slice(-digits) : s;
            };
            const expected=[[columns[1],money(total)],['Bills',bills]];
            if (full>=2 && peak>0n) expected.push(['Highest full '+axis,leaders.join(', ')],['Peak sales',money(peak)]);
            return JSON.stringify(stats)===JSON.stringify(expected);
        });
    }
    function consistentPerformance(reply){
        const views=reply.presentations ?? [reply.presentation];
        if(!Array.isArray(views))return false;
        const daily=views.filter(v=>v?.timeAxis==='day');
        if(views.some(v=>v?.timeAxis!=='day' && (v?.profitBasis!==undefined ||
            v?.stats?.some(p=>p[0]==='Gross profit'))))return false;
        if(!daily.length)return true;
        const series=[];
        for(const view of daily){
            const {stats,profitBasis:b,currencyDigits:digits}=view;
            if(!Array.isArray(stats) || !Number.isInteger(digits) || digits<0 || digits>4)return false;
            if(b===undefined){
                if(view.rows.length && !(typeof view.warning==='string' && view.warning.trim()))return false;
                series.push(view);
                continue;
            }
            if(!b || b.version!==1 || Object.keys(b).length!==5 || view.warning || stats.length!==4 || stats[3][0]!=='Gross profit' ||
               b.sales!==stats[0][1] || (view.currency && view.columns[1]!=='Sales ('+view.currency+')'))return false;
            const amounts=[b.sales,b.tax,b.revenue,b.cogs,stats[3][1]];
            const fixed=new RegExp('^-?(0|[1-9][0-9]{0,15})'+(digits?'[.][0-9]{'+digits+'}':'')+'$');
            if(!amounts.every(v=>typeof v==='string' && fixed.test(v)))return false;
            const [sales,tax,revenue,cost,gross]=amounts.map(v=>BigInt(v.replace('.','')));
            if(sales-tax!==revenue || revenue-cost!==gross)return false;
            series.push({...view,stats:stats.slice(0,3)});
        }
        return consistentSalesTrend({intent:'daily_sales',presentations:series});
    }

    let calculationId=0;
    function profitCalculation(card,view){
        const b=view.profitBasis;
        const id='assist-gross-'+(++calculationId);
        const show=i18n.t('lang_assist_gross_show','Show profit calculation');
        const hide=i18n.t('lang_assist_gross_hide','Hide profit calculation');
        const button=$('<button type="button" class="assist-inline-action assist-gross-toggle" aria-expanded="false">')
            .attr('aria-controls',id).text(show).appendTo(card);
        const box=$('<div class="assist-gross-calculation" hidden>').attr('id',id).appendTo(card);
        for(const [label,value] of [[view.columns[1],b.sales],['Less tax',b.tax],['Net of tax',b.revenue],
            ['Less item costs',b.cogs],['Gross profit',view.stats[3][1]]]){
            const row=$('<div>').appendTo(box);
            $('<span>').text(label).appendTo(row);
            const [whole,fraction]=value.split('.');
            const formatted=BigInt(whole).toLocaleString(reportLocale());
            $('<strong>').text((whole==='-0'?'-0':formatted)+(fraction?'.'+fraction:'')).appendTo(row);
        }
        button.on('click',()=>{
            const open=box.prop('hidden');
            box.prop('hidden',!open);
            button.attr('aria-expanded',String(open)).text(open?hide:show);
        });
    }

    function consistentSalesTrend(reply) {
        if (['weekly_sales','monthly_sales'].includes(reply.intent)) {
            if (!reply.presentation && !reply.presentations) return true;
            const views=reply.presentations ?? [reply.presentation];
            return Array.isArray(views) && !(reply.presentations && reply.presentation) &&
                (!views.length || consistentCalendarSales(reply,views));
        }
        const axis = {daily_sales:'day', hourly_sales:'hour', weekday_sales:'weekday'}[reply.intent];
        if (!axis || (!reply.presentation && !reply.presentations)) return true;
        const views = reply.presentations ?? [reply.presentation];
        if (!Array.isArray(views) || !views.length || (reply.presentations && reply.presentation)) return false;
        const seen = new Set();
        const days = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
        return views.every(view => {
            const {rows,stats,columns,currencyDigits:digits} = view || {};
            const grouped = axis === 'weekday' && view?.timeAxis === 'dayGroups';
            const size = grouped ? 5 : 3;
            const dates = [0,0];
            if (grouped) {
                if (!Array.isArray(view.calendarDates) || view.calendarDates.length !== 2 ||
                    !view.calendarDates.every(d=>typeof d==='string' && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
                        Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10)===d)) return false;
                const [from,to] = view.calendarDates.map(d=>Date.parse(d));
                if (from>to || to-from>367*86400000) return false;
                for(let d=from;d<=to;d+=86400000) dates[Number([0,6].includes(new Date(d).getUTCDay()))]++;
                if (columns?.[0]!=='Day group' || columns[2]!=='Transactions' || columns[3]!=='Days' ||
                    columns[4]!=='Sales/day' || rows?.length!==dates.filter(Boolean).length) return false;
            }
            if ((!grouped && view?.timeAxis !== axis) || view.currencyColumn !== 1 || view.chartColumn !== 1 ||
                !Number.isInteger(digits) || digits < 0 || digits > 4 ||
                !Array.isArray(columns) || columns.length !== size || typeof columns[1] !== 'string' ||
                !Array.isArray(rows) || rows.length > 367 || !Array.isArray(stats) ||
                !rows.every(row => Array.isArray(row) && row.length === size) || seen.has(columns[1])) return false;
            seen.add(columns[1]);
            if (axis !== 'weekday' && rows.length && !trendTicks(view,true)) return false;
            let total = 0n, count = 0, lastDay = -1;
            for (const [label,value,bills,span,average] of rows) {
                if (axis === 'weekday') {
                    const day = (grouped ? ['Weekdays','Weekends'] : days).indexOf(label);
                    if (day <= lastDay) return false;
                    lastDay = day;
                }
                if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(bills) || (grouped ? bills < 0 || (!bills && value!==0) : bills <= 0)) return false;
                const fixed = value.toFixed(digits);
                if (Number(fixed) !== value || value >= 1e21) return false;
                const units = BigInt(fixed.replace('.',''));
                if (grouped && (span!==dates[lastDay] || !span || !Number.isFinite(average) ||
                    average<0 || average>=1e21 || Number(average.toFixed(digits))!==average ||
                    BigInt(average.toFixed(digits).replace('.',''))!==(units+BigInt(Math.floor(span/2)))/BigInt(span))) return false;
                total += units;
                count += bills;
            }
            if (!Number.isSafeInteger(count) || total > BigInt(Number.MAX_SAFE_INTEGER)) return false;
            const money = units => {
                const s = String(units).padStart(digits + 1,'0');
                return digits ? s.slice(0,-digits)+'.'+s.slice(-digits) : s;
            };
            if (stats[0]?.[0] !== columns[1] || stats[0]?.[1] !== money(total) ||
                stats[1]?.[0] !== 'Transactions' || stats[1]?.[1] !== count) return false;
            if (!count) return stats.length === 2;
            const n = BigInt(count);
            if (stats[2]?.[0] !== 'Average bill' || stats[2]?.[1] !== money((total+n/2n)/n)) return false;
            if (grouped || axis !== 'weekday') return stats.length === 3;
            const peak = Math.max(...rows.map(row=>row[1]));
            return stats.length === 4 && stats[3]?.[0] === 'Highest sales' &&
                stats[3]?.[1] === rows.filter(row=>row[1]===peak).map(row=>row[0]).join(', ');
        });
    }

    function consistentForecast(reply) {
        const views=reply.presentations ?? (reply.presentation ? [reply.presentation] : []);
        if(reply.intent!=='sales_forecast')return !reply.presentation?.projection &&
            !(Array.isArray(views) && views.some(v=>v?.projection));
        if(!Array.isArray(views) || views.length>20 || (reply.presentations && reply.presentation))return false;
        const currencies=new Set();
        return views.every(view=>{
            const f=view?.projection, digits=view?.currencyDigits;
            if(!f || typeof f.month!=='string' || f.month!==reply.period ||
                !/^\d{4}-(0[1-9]|1[0-2])$/.test(f.month) ||
                !Number.isInteger(digits) || digits<0 || digits>4 ||
                typeof view.currency!=='string' || !view.currency.trim() ||
                view.version!==1 || view.chartColumn!==1 || view.timeAxis!=='month' ||
                !Array.isArray(view.columns) || view.columns.length!==4 ||
                !view.columns.every(c=>typeof c==='string') ||
                !Array.isArray(view.rows) || view.rows.length<6 || view.rows.length>12 ||
                !view.rows.every(r=>Array.isArray(r) && r.length===4 && Number.isFinite(r[1]) &&
                    Number.isSafeInteger(r[2]) && r[2]>0 && typeof r[3]==='string'))return false;
            const ticks=trendTicks(view);
            if(!ticks || ticks.some((v,i)=>i && v!==ticks[i-1]+1) ||
                ticks.at(-1)+2!==Number(f.month.slice(0,4))*12+Number(f.month.slice(-2)))return false;
            const amount=n=>typeof n==='string' && /^\d+(?:\.\d+)?$/.test(n) &&
                Number(n)*10**digits<=Number.MAX_SAFE_INTEGER && Number(n).toFixed(digits)===n;
            const stats=view.stats;
            const code=view.currency.trim().toUpperCase();
            if(currencies.has(code) || view.title!=='Sales outlook · '+view.currency ||
                view.columns.join('|')!=='Month|Actual ('+view.currency+')|Bills|Past estimate' ||
                view.composition || view.percentageColumn!=null || (view.currencyColumn!=null && view.currencyColumn!==1) ||
                ![f.low,f.value,f.high].every(amount) || !Array.isArray(stats) || stats.length!==4 ||
                !stats.every(entry=>Array.isArray(entry) && entry.length===2) ||
                stats[0][0]!=='Estimate · '+f.month || stats[0][1]!==f.value ||
                stats[1][0]!=='Mean absolute error' || !amount(stats[1][1]) ||
                stats[2][0]!=='Historical checks' || stats[2][1]!==view.rows.length-4 ||
                stats[3][0]!=='Days forecast')return false;
            currencies.add(code);
            // Recompute the same rolling daily-rate estimate at each cutoff.
            // Keep the unfinished month out of both the backtest and prediction.
            const days=month=>new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).getUTCDate();
            const units=s=>BigInt(s.replace('.',''));
            const round=(total,divisor)=>(total+divisor/BigInt(2))/divisor;
            const actual=[],spans=[];
            function predict(start,length){
                return round((actual[start]+actual[start+1]+actual[start+2])*BigInt(length),
                    BigInt(spans[start]+spans[start+1]+spans[start+2]));
            }
            let totalError=BigInt(0),radius=BigInt(0);
            for(const [i,[label,value,,past]] of view.rows.entries()){
                const fixed=value.toFixed(digits);
                if(!amount(fixed) || Number(fixed)!==value)return false;
                actual.push(units(fixed));
                spans.push(days(label));
                if(i<4){
                    if(past!=='—')return false;
                    continue;
                }
                const check=predict(i-4,spans[i]);
                if(!amount(past) || units(past)!==check)return false;
                const error=actual[i]>check?actual[i]-check:check-actual[i];
                totalError+=error;
                if(error>radius)radius=error;
            }
            const estimate=predict(actual.length-3,days(f.month));
            return stats[3][1]===days(f.month) && units(stats[1][1])===round(totalError,BigInt(actual.length-4)) &&
                units(f.value)===estimate && units(f.high)===estimate+radius &&
                units(f.low)===(estimate>radius?estimate-radius:BigInt(0));
        });
    }

    // Validate displayed cents with decimal multiplication. Do not round
    // the cost first or use binary rounding on fractional stock quantities.
    function purchaseLineMatches(item,cents){
        if(!Number.isFinite(item?.qty_ordered) || item.qty_ordered<=0 ||
            !Number.isFinite(item.unit_cost) || item.unit_cost<0 ||
            !Number.isSafeInteger(cents) || cents<0)return false;
        let value=100n,scale=0;
        for(const input of [item.qty_ordered,item.unit_cost]){
            const [base,exponent='0']=String(input).split('e');
            const [whole,part='']=base.split('.');
            value*=BigInt(whole+part);
            scale+=part.length-Number(exponent);
        }
        const divisor=10n**BigInt(Math.max(scale,0));
        return BigInt(cents)===(value*10n**BigInt(Math.max(-scale,0))+divisor/2n)/divisor;
    }

    function purchaseReviewTotal(order) {
        const cents=order.order_total_cents;
        if(!Number.isSafeInteger(cents) || cents<0)throw new Error('Check the purchase order total.');
        return (cents/100).toFixed(2);
    }

    // Keep each report's live controls and row identity when leaving the conversation.
    let reportWorkspace=null;
    function reportWorkspaceButtons(cards,dashboard){
        if(!cards.length || typeof window.HTMLDialogElement?.prototype.showModal!=='function')return;
        const titles=cards.map(card=>card.children('h3').text());
        const shortcuts=dashboard && cards.length>1 && titles.every(Boolean)
            ? $('<div class="assist-dashboard-links" role="group" data-t-aria-label="lang_reports_in_this_answer">')
                .attr('aria-label',i18n.t('lang_reports_in_this_answer','Reports in this answer')).insertBefore(cards[0])
            : null;
        cards.forEach((card,index)=>{
            const label=i18n.t('lang_rd_full_screen','Full screen');
            const trigger=$('<button type="button" class="assist-open-report" aria-haspopup="dialog">')
                .attr({'aria-label':label+' · '+titles[index],title:label})
                .html(icon('expand')).prependTo(card);
            const link=shortcuts && $('<button type="button" aria-haspopup="dialog">')
                .text(titles[index]).appendTo(shortcuts);
            trigger.add(link).on('click',event=>{
                const opener=event.currentTarget;
                if(reportWorkspace || !opener.isConnected)return;
                const originalTop=feed[0].scrollTop;
                const dialog=$('<dialog class="assist-report-workspace">').appendTo(feed);
                const bar=$('<div class="assist-report-top">').appendTo(dialog);
                const close=$('<button type="button" class="assist-report-back" autofocus>').html(icon('restore')).appendTo(bar);
                $('<span>').text(i18n.t('lang_back_to_chat','Back to chat')).appendTo(close);
                const current=$('<strong role="status">').appendTo(bar);
                const nav=cards.length>1?$('<div class="assist-report-switch" role="group" aria-label="Reports in this answer" data-t-aria-label="lang_reports_in_this_answer">').appendTo(dialog):null;
                const body=$('<div class="assist-report-body" tabindex="0" role="region">').appendTo(dialog);
                const slots=cards.map(c=>$('<div aria-hidden="true" class="assist-report-slot">').hide().insertBefore(c));
                let active=-1;
                const positions=[];
                let pagerSlot;
                function restore(){
                    if(active<0)return;
                    positions[active]=body.scrollTop();
                    if(pagerSlot){
                        pagerSlot.replaceWith(dialog.children('.assist-table-pages'));
                        pagerSlot=null;
                    }
                    cards[active].insertAfter(slots[active].hide());
                    cards[active].find('.assist-data-pane[role="region"]').attr('tabindex',0);
                }
                function show(i){
                    if(i===active)return;
                    restore();
                    active=i;
                    slots[i].height(cards[i].outerHeight(true)).show();
                    current.text(i18n.t('lang_ai_assist','AI Assist')+(cards.length>1?' · '+(i+1)+' / '+cards.length:''));
                    dialog.attr('aria-label',titles[i]);
                    body.attr('aria-label',titles[i]).append(cards[i]);
                    // Reserve space outside the scroll area so pagination never covers a row.
                    const pager=cards[i].children('.assist-table-pages');
                    if(pager.length){
                        pagerSlot=$('<span hidden>').insertBefore(pager);
                        pager.appendTo(dialog);
                    }
                    body.scrollTop(positions[i]||0);
                    // Only the outer body scrolls when the entire table is visible.
                    cards[i].find('.assist-data-pane[role="region"]').attr('tabindex',-1);
                    nav?.children().each(function(n){$(this).attr('aria-pressed',String(n===i));});
                    if(nav){
                        const button=nav.children()[i];
                        if(button.offsetLeft<nav[0].scrollLeft || button.offsetLeft+button.offsetWidth>nav[0].scrollLeft+nav[0].clientWidth)
                            button.scrollIntoView({inline:'nearest',block:'nearest'});
                    }
                }
                if(nav){
                    const prefix=titles[0].split(' · ')[0]+' · ';
                    const byCurrency=titles.every(name=>name.startsWith(prefix) && /^[A-Z]{3}$/.test(name.slice(prefix.length)));
                    titles.forEach((title,i)=>{
                        $('<button type="button">').attr('aria-label',title).text(byCurrency?title.slice(prefix.length):title)
                            .appendTo(nav).on('click',()=>show(i));
                    });
                }
                function finish(refocus=true){
                    if(reportWorkspace!==finish)return;
                    reportWorkspace=null;
                    restore();
                    slots.forEach(slot=>slot.remove());
                    if(dialog[0].open)dialog[0].close();
                    dialog.remove();
                    feed.scrollTop(originalTop);
                    if(refocus && opener.isConnected){
                        opener.focus({preventScroll:true});
                        const rect=opener.getBoundingClientRect(),box=feed[0].getBoundingClientRect();
                        if(rect.top<box.top || rect.bottom>box.bottom)opener.scrollIntoView({block:'nearest'});
                    }
                }
                finish.cards=cards;
                reportWorkspace=finish;
                close.on('click',()=>finish());
                dialog.on('cancel',e=>{e.preventDefault();finish();}).on('close',()=>finish());
                dialog.on('keydown',e=>{
                    e.stopPropagation();
                    if(e.key==='Escape' && !e.originalEvent?.isComposing){e.preventDefault();finish();}
                });
                dialog.attr('aria-label',titles[index]);
                dialog[0].showModal();
                show(index);
                const viewport=window.visualViewport;
                if(viewport && viewport.scale===1)fitVisibleArea();
            });
        });
    }

    const filteredReports=new WeakMap();
    const batchReviews=new WeakMap();
    const returnTables=new WeakMap();
    function completeBatch(reply){
        if(!reply.proposal || reply.batch_size===undefined)return true;
        const view=reply.presentation;
        return Number.isSafeInteger(reply.batch_size) && reply.batch_size>0 && !reply.presentations &&
            Array.isArray(view?.rows) && view.rows.length===reply.batch_size &&
            Array.isArray(view.columns) && view.columns.length>=(reply.catalog_kind==='barcodes'?3:4) &&
            view.rows.every(row=>Array.isArray(row) && row.length===view.columns.length &&
                typeof row[0]==='string' && row[0].trim() && row[2]!=null &&
                (reply.catalog_kind==='barcodes'||row[3]!=null));
    }
    // Only render confirmed server fields. The original answer is the fallback
    // for a different presentation version or a record missing required fields.
    function approvalCard(reply){
        const kind=reply.catalog_kind;
        const availability=kind==='archive'||kind==='restore';
        const data=availability?reply.availability_review:reply.review_details;
        const contact=kind==='customer_contact';
        const titles={archive:'Withdraw product',restore:'Restore product',customer:'New customer',customer_contact:'Update contact',category:'New category',price:'Selling price',create:'New item'};
        if(!reply.proposal || reply.intent!=='catalog_review' || !Object.hasOwn(titles,kind) ||
            data?.version!==1 || reply.batch_size!==undefined || (!contact && !availability && reply.presentation) ||
            ![data.outlet,data.name].every(v=>typeof v==='string' && v.trim()))return;
        const fields=[];
        if(availability){
            if(!/^[a-f0-9]{24}$/i.test(data.itemId) || reply.review_details!==undefined ||
                !Number.isSafeInteger(data.bundles) || data.bundles<0 || reply.presentations ||
                data.from!==(kind==='archive') || data.to!==(kind==='restore') ||
                (data.sku!==null && typeof data.sku!=='string') ||
                reply.presentation?.title!==data.name ||
                JSON.stringify(reply.presentation?.rows)!==JSON.stringify([['SKU',data.sku || 'Unassigned'],['Used in bundles',data.bundles]]))return;
            fields.push(['Current',data.from?'On sale':'Off sale'],['Proposed',data.to?'On sale':'Off sale']);
        }else if(contact){
            const rows=reply.presentation?.rows;
            const label=data.field==='email'?'Email':data.field==='phone'?'Phone':null;
            if(!label || !/^[a-f0-9]{24}$/i.test(data.customerId) || reply.presentation?.version!==1 ||
                !Array.isArray(rows) || rows.length!==1 || !Array.isArray(rows[0]) || rows[0].length!==3 ||
                rows[0][0]!==label || !rows[0].every(v=>typeof v==='string' && v.trim()) || rows[0][1]===rows[0][2])return;
            fields.push(['Current '+label.toLowerCase(),rows[0][1]],['New '+label.toLowerCase(),rows[0][2]]);
        }else if(kind==='customer'){
            if(typeof data.phone!=='string'||!data.phone.trim())return;
            fields.push(['Phone',data.phone]);
        }else if(kind==='category'){
            if(data.discount!==0)return;
            fields.push(['Default discount','0%']);
        }else{
            const valid=v=>typeof v==='number' && Number.isFinite(v) && v>=0;
            if(!valid(data.amount)||typeof data.currency!=='string'||!data.currency.trim())return;
            const money=value=>data.currency+' '+value;
            if(kind==='price'){
                if(data.previous!==null&&!valid(data.previous))return;
                fields.push(['Current',data.previous===null?'Unset':money(data.previous)],['Proposed',money(data.amount)]);
            }else{
                if(data.stock!==0)return;
                if(reply.includesCost){
                    if(!valid(data.purchaseCost)||data.purchaseCost>data.amount)return;
                    fields.push(['Purchase cost',money(data.purchaseCost)]);
                }
                fields.push(['Selling price',money(data.amount)],['Opening stock','0']);
                if(data.includedTax)fields.push(['Tax included',data.includedTax]);
            }
            if(data.additionalTax)fields.push(['Tax added',data.additionalTax]);
        }
        start.prop('hidden',true);
        const card=$('<div class="assist-approval-card" role="group" data-state="review">')
            .toggleClass('assist-availability-card',availability)
            .attr('aria-label',titles[kind]+' · '+data.name).appendTo(feed);
        const head=$('<div class="assist-approval-heading">').appendTo(card);
        $('<strong>').text(titles[kind]).appendTo(head);
        const badge=$('<span>').text(i18n.t('lang_review_title', 'Review')).appendTo(head);
        if(!availability)$('<div class="assist-approval-outlet">').text(data.outlet).appendTo(card);
        const block=$('<div class="assist-approval-body">').appendTo(card);
        $('<strong dir="auto">').text(data.name).appendTo(block);
        if(availability)$('<div class="assist-approval-outlet" dir="auto">').text(data.outlet+(data.sku?' · SKU '+data.sku:'')).appendTo(block);
        else if(data.sku)$('<div dir="auto">').text('SKU '+data.sku).appendTo(block);
        const facts=$('<dl>').toggleClass('assist-price-pair',kind==='price'||availability)
            .toggleClass('assist-contact-pair',contact).appendTo(block);
        for(const [label,value] of fields){
            const field=$('<div>').appendTo(facts);
            $('<dt>').text(label).appendTo(field);
            $('<dd dir="auto">').text(value).appendTo(field);
        }
        if(availability){
            const warning=!data.to && data.bundles>0;
            const detail=warning ? data.bundles+(data.bundles===1?' bundle needs':' bundles need')+' a replacement before checkout.'
                :'Stock and prices stay unchanged.';
            $('<div class="assist-availability-note">').toggleClass('needs-review',warning).text(detail).appendTo(block);
        }
        return {
            card,
            reveal(){
                const offset=card[0].getBoundingClientRect().top-feed[0].getBoundingClientRect().top-8;
                if(offset<0)feed[0].scrollTop+=Math.floor(offset);
            },
            state(key,label){
                card.attr('data-state',key);
                badge.text(label);
            },
            finish(result){
                const saved=result.intent==='catalog_saved';
                this.state(saved?'saved':'closed',saved?'Saved':'Reviewed');
                if(saved&&contact){
                    facts.find('dt').eq(0).text('Previous '+data.field);
                    facts.find('dt').eq(1).text('Saved '+data.field);
                }
                if(saved&&availability){
                    facts.find('dt').eq(0).text(i18n.t('lang_previous', 'Previous'));
                    facts.find('dt').eq(1).text(i18n.t('lang_saved_2', 'Saved'));
                }
                if(saved&&kind==='price'){
                    facts.find('dt').eq(0).text(i18n.t('lang_previous', 'Previous'));
                    facts.find('dt').eq(1).text(i18n.t('lang_saved_price', 'Saved price'));
                }
                const summary=$('<div class="assist-approval-result" role="status" tabindex="-1">')
                    .appendTo(card).text(result.answer);
                viewSavedRecord(result,card);
                if(document.activeElement===document.body)summary.trigger('focus');
            },
        };
    }
    function settingCard(r,revision,question){
        const proof=r.setting_approval, state=r.setting_status;
        const review=r.setting_review;
        const route=review?.route||state?.route;
        const config=new Map([
            ['receipt-footer',['footer','Receipt footer']],
            ['receipt-auto-print',['enabled','Automatic receipt printing']],
            ['response-language',['language','Response language']],
        ]).get(route);
        const outlet=String(PosnicPro.local.get('branch_id_set'));
        const current=()=>revision===turn && outlet===String(PosnicPro.local.get('branch_id_set'));
        const [field,title]=config||[];
        const value=review?.payload?.[field];
        const language=new Map(Object.entries({auto:'Automatic',en:'English',ta:'Tamil',hi:'Hindi',te:'Telugu',
            ml:'Malayalam',kn:'Kannada',ar:'Arabic',fr:'French',es:'Spanish'}));
        const proposed=field==='enabled'?(value?'On':'Off'):field==='language'?language.get(value):value;
        const validState=state?.schema===1 && state.route===route && state.outlet===outlet &&
            typeof state.current==='string' && state.current.trim() && state.current.length<=120;
        if(!config || (state && !validState) || (review ?
            r.intent!=='settings_action'||proof?.review_outlet!==outlet||!/^([a-f0-9]{64})$/.test(proof?.review_token)||
            proof.conversation_id!==(r.conversation_id||'') || typeof proposed!=='string'||!proposed.trim()||
            proposed.length>120 || (field==='enabled' && typeof value!=='boolean') :
            r.intent!=='setting_status'||!validState||proof)){
            line('This setting review is unavailable. Ask again in the current outlet.');
            return;
        }
        const card=$('<section class="assist-setting-card assist-answer">').attr('aria-label',title).appendTo(feed);
        const header=$('<div class="assist-setting-title">').appendTo(card);
        $('<strong>').text(title).appendTo(header);
        $('<span>').text(field==='language'?'Shop account':'This outlet').appendTo(header);
        const list=$('<dl>').appendTo(card);
        function row(key,text){
            const entry=$('<div>').appendTo(list);
            $('<dt>').text(key).appendTo(entry);
            $('<dd dir="auto">').text(text).appendTo(entry);
        }
        if(validState)row(review?'Current':'Current value',state.current);
        if(!review)return;
        row('Proposed',proposed);
        if(field==='enabled')$('<p>').text(value?'Future sales will use the selected receipt printer.':
            'You can still print individual receipts.').appendTo(card);
        const status=$('<div role="status" data-setting-result tabindex="-1">').appendTo(card);
        const actions=$('<div class="assist-setting-actions">').appendTo(card);
        const apply=$('<button type="button" data-pending-setting>').text(i18n.t('lang_apply_change', 'Apply change')).appendTo(actions);
        const edit=$('<button type="button">').text(i18n.t('lang_edit_request', 'Edit request')).appendTo(actions);
        const reuse=field==='footer'?'Set receipt footer to '+value:question;
        function finish(kind,message,focus){
            actions.empty();
            card.attr('data-state',kind);
            list.find('dt').first().text(validState?'At review':'Requested');
            list.find('dt').last().text(kind==='saved'?'Saved value':'Requested');
            status.text(message);
            if(kind==='uncertain' && validState){
                $('<button type="button">').text(i18n.t('lang_check_setting', 'Check setting')).appendTo(actions).on('click',function(){
                    if(!current()||sending||!this.isConnected)return;
                    this.disabled=true;
                    enqueue({text:'Check '+title.toLowerCase()});renderQueue();drain();
                });
            }
            if(focus && document.activeElement===document.body)status.trigger('focus');
            if(focus)(actions.children().length?actions[0]:status[0]).scrollIntoView({block:'nearest'});
        }
        card.one('retireSetting',()=>{
            if(apply.is('[aria-busy=true]')||!apply[0].isConnected)return;
            finish('closed','Review closed. No change submitted.',false);
        });
        edit.on('click',()=>{
            if(!current()||edit.prop('disabled'))return;
            if(input.val().trim()){
                status.text(i18n.t('lang_finish_your_draft_before_editing_this_requ', 'Finish your draft before editing this request.'));
                input.trigger('focus');return;
            }
            card.trigger('retireSetting');
            input.val(reuse).trigger('input').trigger('focus');
        });
        apply.on('click',async function(){
            if(this.disabled||!current()||changingAccess||!access.cloud||access.mode==='read')return;
            const focused=document.activeElement===this;
            edit.prop('disabled',true);
            apply.attr('aria-busy','true');refreshApprovalButtons();
            status.text('Checking the saved setting…');
            let verified=false;
            try{
                const {confirmation}=await request(route,{[field]:value,review_token:proof.review_token,
                    review_outlet:proof.review_outlet,conversation_id:proof.conversation_id},'PATCH');
                verified=confirmation?.schema===1 && confirmation.route===route &&
                    confirmation.outlet===outlet && confirmation.value===value;
            }catch{
                // The write may have committed. Only offer a fresh read.
            }
            if(!current()){card.remove();return;}
            if(verified)finish('saved',i18n.t('lang_setting_saved','Setting saved.'),focused);
            else finish('uncertain',validState?'Change unconfirmed. Check before trying again.':
                'Change unconfirmed. Verify the setting in POS.',focused);
        });
        refreshApprovalButtons();
    }

    function openSource(opener, citation, publishedText) {
        if(reportWorkspace || !opener.isConnected)return;
        const dialog=$('<dialog class="assist-source-reader">').attr('aria-label',citation.title).appendTo(panel);
        const top=$('<div class="assist-source-heading">').appendTo(dialog);
        $('<strong dir="auto">').text(citation.title).appendTo(top);
        const close=$('<button type="button" autofocus>').html(icon('close'))
            .attr('aria-label',i18n.t('lang_close','Close')).appendTo(top);
        const body=$('<div class="assist-source-body" tabindex="0" role="region">')
            .attr('aria-label',i18n.t('lang_reference_title','Reference')).appendTo(dialog);
        function finish(restore=true) {
            if(reportWorkspace!==finish)return;
            reportWorkspace=null;
            if(dialog[0].open)dialog[0].close();
            dialog.remove();
            if(restore && opener.isConnected)opener.focus({preventScroll:true});
        }
        reportWorkspace=finish;
        close.on('click',()=>finish());
        dialog.on('cancel',e=>{e.preventDefault();finish();}).on('close',()=>finish())
            .on('keydown',e=>e.stopPropagation());
        dialog[0].showModal();
        if(publishedText){
            $('<p dir="auto">').text(publishedText).appendTo(body);
            return;
        }
        async function load(){
            if(body.find('button').length)close.trigger('focus');
            body.empty().attr('aria-busy','true');
            const status=$('<p role="status">').text(i18n.t('lang_assist_response_wait','Waiting for response')).appendTo(body);
            try{
                const query=new URLSearchParams({revision:citation.revision,chunk:citation.chunk,source_version:citation.source_version});
                const source=await request('documents/'+citation.document_id+'?'+query);
                if(reportWorkspace!==finish)return;
                if(source?.source_version!==citation.source_version || source._id!==citation.document_id ||
                   source.title!==citation.title || typeof source.content!=='string')throw Error();
                status.remove();
                const sections=source.sections?.length?source.sections:[{text:source.content}];
                for(const section of sections){
                    if(section.page!=null)$('<strong>').text(i18n.t('lang_page','Page')+' '+section.page).appendTo(body);
                    $('<p dir="auto">').text(section.text).appendTo(body);
                }
            }catch{
                if(reportWorkspace!==finish)return;
                status.text(i18n.t('lang_unavailable','Unavailable'));
                $('<button type="button">').text(i18n.t('lang_retry','Retry')).one('click',load).appendTo(body);
            }finally{body.attr('aria-busy','false');}
        }
        load();
    }
    // A denied export or full preview invalidates every card in that answer.
    // Keep unrelated turns and the operator's unsent text intact.
    const reportViews=new WeakMap(),downloadViews=new WeakMap();
    const receivingReports=new Set(['outstanding_orders','supplier_balances','supplier_terms',
        'alternative_suppliers','supplier_prices','cheapest_supplier','purchase_increases']);
    function reportControls(report){
        const actions=$('<div class="assist-record-actions">').appendTo(feed);
        const view=reportViews.get(report);
        if(view){
            view.actions=actions;
            downloadViews.set(actions[0],view);
            // The filtered export lives inside the valuation or pricing card.
            // A refusal there invalidates the same answer as the full export.
            view.nodes.find('.assist-valuation .assist-record-actions').each((_,node)=>downloadViews.set(node,view));
        }
        return actions;
    }
    function withdrawReport(view,error){
        if(error.status!==403 || !view?.actions?.[0].isConnected)return false;
        // The health endpoint denies access for the entire outlet, including
        // older reports that did not initiate this download.
        if(view.intent==='business_health')
            return removeReportViews(view,error.message,row=>row.intent===view.intent && row.branch===view.branch);
        return retireReports(view,error.message,error.code==='ASSIST_CATALOG_FINANCIALS');
    }
    const itemOnlyCatalog=new Set(['low_stock','negative_stock','stock_quantity','zero_stock','out_of_stock','missing_product_images',
        'missing_selling_prices','catalog_name_review','duplicate_products']);
    // Only recheck chats that still show an employee list. A new directory
    // answer is already current. Otherwise use the same scoped history read
    // as reopening the conversation, including after an outlet transfer.
    async function refreshDirectory(reply,revision){
        const nodes=feed.children('.assist-employee-directory').toArray().filter(node=>downloadViews.has(node));
        if(!nodes.length)return;
        const id=conversation,branch=String(PosnicPro.local.get('branch_id_set'));
        const current=row=>row?.intent==='employee_list' && row.scope?.branch_id===branch &&
            typeof row.answer==='string' && row.answer && row.link==='#/users';
        let directory=current(reply) && reply.conversation_id===id ? reply : null;
        let unavailable=false;
        if(!directory && id){
            try{
                const chat=await request('history/'+encodeURIComponent(id)+'?view=directory');
                if(chat?._id!==id)unavailable=true;
                else if(current(chat.directory))directory=chat.directory;
                else if(Array.isArray(chat.messages)){
                    // Older servers ignore the view parameter and return full history.
                    directory=chat.messages.find(m=>m.role==='assistant' && current(m.payload))?.payload;
                }else if(chat.directory!==null)unavailable=true;
            }catch{unavailable=true;}
        }
        if(revision!==turn || conversation!==id || !currentChatSession())return;
        if(!directory){
            const message=unavailable?i18n.t('lang_assist_history_unavailable','Could not load chat history.'):
                i18n.t('lang_user_title','Employees')+' — '+i18n.t('lang_permission_is_required','Permission is required');
            removeReportViews(null,message,row=>row.intent==='employee_list');
            return;
        }
        for(const node of nodes){
            if(!node.isConnected)continue;
            const answer=downloadViews.get(node)?.nodes.filter('.assist-answer');
            if(answer?.length!==1 || answer.text()===directory.answer)continue;
            const currentLabel=i18n.t('lang_current','Current')+' · '+i18n.t('lang_user_title','Employees');
            answer.text(directory===reply?currentLabel+'\n\n'+directory.answer:directory.answer);
        }
    }
    const breakdowns={
        profit_opportunities:{page:'#/sales',file:'profit_opportunities',fields:['Product','Units below cost','Sale lines','Overall gross profit','Shortfall','Next step']},
        purchase_budget:{page:'#/purchaseorders',file:'purchase_budget',fields:['Item','Need','Buy','Unit cost','Spend','Status']},
        sales_forecast:{page:'#/sales',file:'sales_forecast',fields:['Month','Actual sales','Bills','Past estimate','Forecast month','Forecast sales','Mean absolute error']},
        daily_discounts:{page:'#/sales',file:'daily_discounts',fields:['Sale date','Discounts','Discounted bills']},
        daily_refunds:{page:'#/sales',file:'daily_refunds',fields:['Return date','Refunds','Returns']},
        weekly_sales:{page:'#/sales',file:'weekly_sales',fields:['Week starting','Sales','Bills','Period']},
        monthly_sales:{page:'#/sales',file:'monthly_sales',fields:['Month','Sales','Bills','Period']},
        payment_mix:{page:'#/paymentReport',file:'sales_by_payment',fields:['Payment method','Sales','Share (%)']},
        category_performance:{page:'#/categoryReport',file:'sales_by_category',fields:['Category','Sales','Share (%)','Units sold']},
    };
    const checkedReports=new Set([...Object.keys(breakdowns),'employee_sales','employee_performance','employee_ranking','customer_ranking','customer_breakdown',
        'business_health','business_review','comparison','quote_funnel']);
    async function currentReportAccess(id){
        if(id){
            try{
                const chat=await request('history/'+encodeURIComponent(id)+'?view=report_access');
                if(chat?._id===id && Array.isArray(chat.exchanges))return new Set(chat.exchanges);
            }catch{
                // Unverified results cannot remain on screen.
            }
        }
        return new Set();
    }
    function applyReportAccess(allowed){
        removeReportViews(null,i18n.t('lang_report_access_is_required','Report access is required.'),
            row=>checkedReports.has(row.intent) && (!row.exchange || !allowed.has(row.exchange)));
    }
    async function canExportSnapshot(report,current){
        if(!current())return false;
        const id=conversation, allowed=await currentReportAccess(id);
        if(!current() || conversation!==id)return false;
        applyReportAccess(allowed);
        return current() && report.exchange_id && allowed.has(report.exchange_id);
    }
    async function refreshOpenReports(reply,revision){
        const id=conversation;
        await refreshDirectory(reply,revision);
        if(revision!==turn || conversation!==id || !currentChatSession() || !feed.children('.assist-checked-report').length)return;
        const allowed=await currentReportAccess(id);
        if(revision!==turn || conversation!==id || !currentChatSession())return;
        applyReportAccess(allowed);
    }
    function applyReportRestrictions(url,response){
        if(url==='ask')applyCatalogRestriction(response?.catalog_restriction);
        if(url==='ask' && feed.children('.assist-outlet-report').length){
            const allowed=new Set(Array.isArray(response?.visible_outlets)?response.visible_outlets:[]);
            removeReportViews(null,i18n.t('lang_report_access_is_required','Report access is required.'),
                row=>row.outlets && (!row.outlets.length || row.outlets.some(id=>!allowed.has(id))));
        }
        if(!['ask','reports/product-ranking'].includes(url) || !Array.isArray(response?.visible_rankings))return;
        const branch=String(PosnicPro.local.get('branch_id_set'));
        const message=i18n.t('lang_report_access_is_required','Report access is required.');
        const visible=new Set(response.visible_rankings);
        removeReportViews(null,message,row=>row.rankingBranch===branch &&
            (!visible.has(row.intent) || row.sections?.some(section=>!visible.has(section))));
    }
    function applyCatalogRestriction(restriction){
        if(restriction!=='items' && restriction!=='costs')return;
        const costsOnly=restriction==='costs';
        const label=costsOnly?i18n.t('lang_po_cost','Purchase cost'):i18n.t('lang_items','Items');
        const message=label+' — '+i18n.t('lang_permission_is_required','Permission is required');
        retireReports({catalogBranch:String(PosnicPro.local.get('branch_id_set'))},message,costsOnly);
    }
    function retireReports(view,message,costsOnly){
        const {catalogBranch}=view;
        return removeReportViews(view,message,row=>(row===view || (catalogBranch && row.catalogBranch===catalogBranch)) &&
            (!costsOnly || row.financial));
    }
    function removeReportViews(view,message,restricted){
        const active=document.activeElement;
        const affected=new Set();
        if(view?.actions && restricted(view))affected.add(view);
        feed.children().each((_,node)=>{
            const other=downloadViews.get(node);
            if(other && restricted(other))affected.add(other);
        });
        if(!affected.size)return false;
        const first=affected.values().next().value;
        const actions=first.actions || $('<div class="assist-record-actions">').insertBefore(first.nodes.first());
        const exchanges=new Set([...affected].map(row=>row.exchange).filter(Boolean));
        const ratings=feed.children('.assist-rating').filter((_,node)=>exchanges.has($(node).data('exchange')));
        const closeWorkspace=reportWorkspace?.cards?.some(card=>
            [...affected].some(row=>row.nodes.is(card)));
        const restore=closeWorkspace || ratings.has(active).length || [...affected].some(row=>row.actions?.[0].contains(active) ||
            row.nodes.toArray().some(node=>node.contains(active)));
        ratings.remove();
        if(closeWorkspace)reportWorkspace(false);
        for(const row of affected){
            // Leave each question paired with an explanation. Announce the
            // permission change once, even when it removes several answers.
            if(row!==first && row.nodes.length){
                const note=$('<div class="assist-record-actions">').insertBefore(row.nodes.first());
                $('<small data-error="true">').text(message).appendTo(note);
            }
            row.nodes.remove();
            if(row.actions){
                downloadViews.delete(row.actions[0]);
                if(row.actions!==actions)row.actions.remove();
            }
        }
        const notice=$('<small role="alert" tabindex="-1" data-error="true">').text(message);
        actions.empty().append(notice);
        if(restore)notice.trigger('focus');
        if(restore || affected.has(view))notice[0].scrollIntoView({block:'nearest',inline:'nearest'});
        return true;
    }
    function answerLine(reply) {
        if(!completeBatch(reply))return;
        if(!consistentQuoteFunnel(reply)){
            line(i18n.t('lang_assist_funnel_inconsistent','Quote conversion unavailable. The stage counts and percentages could not be verified. Run the report again.'));
            return;
        }
        if(!consistentProfit(reply)){
            line(i18n.t('lang_assist_profit_inconsistent','Profit comparison unavailable. The amounts or periods do not agree. Run the report again.'));
            return;
        }
        if(!consistentForecast(reply)){
            line(reportProblem(reply));
            return;
        }
        if(!consistentStockAge(reply)){
            line(reportProblem(reply));
            return;
        }
        if(!consistentSalesTrend(reply)){
            line(i18n.t('lang_assist_sales_trend_inconsistent','Sales trend unavailable. The reporting periods or totals could not be verified. Run the report again.'));
            return;
        }
        if(hasSchedulePreview(reply))return;
        const citations=Array.isArray(reply.citations)?reply.citations:[];
        const used=new Set();
        const answer=String(reply.answer||'').replace(/[ \t]*\[(\d+)\]/g,(marker,number)=>{
            const index=Number(number)-1;
            if(!citations[index]?.title)return marker;
            used.add(index);
            return '';
        });
        // Low stock links to the native watchlist instead of the catalog CSV
        // endpoint. It still belongs to the current outlet's item permissions.
        const catalogBranch=reply.catalog_branch || (reply.intent==='low_stock' && String(PosnicPro.local.get('branch_id_set')));
        const dashboard=['business_performance','inventory_health','commerce_review'].includes(reply.intent);
        const outletReport=['outlet_comparison','outlet_sales_ranking','outlet_bill_ranking'].includes(reply.intent);
        const checkedReport=checkedReports.has(reply.intent);
        const reportStart=reply.intent==='employee_list' || checkedReport || outletReport || dashboard || reply.ranking_export || catalogBranch || receivingReports.has(reply.intent) ? feed.children().length : null;
        if(reply.intent==='purchase_receive' && Array.isArray(reply.deliveries) && reply.scope?.branch_id)deliveryForm(reply,answer);
        else if(reply.intent==='business_performance' && answer.includes('\n')){
            const [title,...facts]=answer.split('\n');
            const summary=line('').addClass('assist-performance-summary');
            $('<strong>').text(title).appendTo(summary);
            for(const fact of facts)$('<p>').text(fact).appendTo(summary);
        }
        else {
            const message=line(reply.presentation && typeof reply.summary === 'string' ? reply.summary : answer);
            // Invoice panel labels can also be aliases for unrelated menu commands.
            if(reply.mode==='purchase_guide' && reply.link){
                for(const link of message[0].querySelectorAll('a.assist-page-link')){
                    if(link.hash!==reply.link)link.replaceWith(link.textContent);
                }
            }
        }
        let views = Array.isArray(reply.presentations) ? reply.presentations : [reply.presentation];
        if(reply.intent==='price_estimate' && views.length===1 &&
            reply.summary && reply.summary===answer && views[0]?.layout==='basketCheck' &&
            views[0].summaryComplete===true && views[0].rows?.length===1 && !views[0].note)
            views=[];
        if(reply.intent==='purchase_budget' && reply.scope?.shortfalls && !reply.budget_review &&
            views.length===1 && views[0]?.layout==='stockPlanning' && views[0].summaryComplete===true)
            views=[];
        // Employee reports split one ordered directory into transport pages.
        // Keep a single search and pager across those pages, without merging
        // unrelated report sections or modifying the stored response.
        if(['employee_performance','employee_ranking'].includes(reply.intent) && views.length>1 && views.length<=20 &&
           views.every(v=>v?.version===1 && v.paginate===true && v.title===views[0].title &&
             v.note===views[0].note && Array.isArray(v.rows) && v.rows.length<=500 &&
             JSON.stringify(v.columns)===JSON.stringify(['Employee','Recorded sales','Bills']))){
            views=[{...views[0],rows:views.flatMap(v=>v.rows)}];
        }
        const cards=[];
        if(reply.intent==='stock_valuation' && reply.breakdown)cards.push(businessReport(reply.breakdown,reply.scope,reply.breakdown.paginate===true || Array.isArray(reply.breakdown.orderIds),reply.intent,[reply.breakdown],reply));
        for (const view of views) {
            const table=businessReport(view, reply.scope, Array.isArray(view?.orderIds) || view?.paginate === true, reply.intent, views, reply);
            if(table && reply.proposal && (reply.batch_size===1 || table.find('.assist-report-filter input').length))
                batchReviews.set(reply,table);
            if(reply.intent==='sale_return' && table) returnTables.set(reply,table);
            else if(table && !view.orderIds && !view.draftColumn && !reply.proposal && !reply.purchase_review)cards.push(table);
        }
        const reports=cards.filter(Boolean);
        if((nameReports.has(reply.intent) && reply.presentation.rows.length) || reports.length>1 || reports.some(c=>c.find('[data-display],.assist-report-filter,tbody tr:nth-child(4),thead th:nth-child(4)').length))
            reportWorkspaceButtons(reports,['business_performance','inventory_health'].includes(reply.intent));
        if(reportStart!==null){
            const nodes=feed.children().slice(reportStart);
            const financial=!itemOnlyCatalog.has(reply.intent) &&
                !(reply.intent==='incomplete_catalog' && reply.checks_purchase_cost===false);
            const view={catalogBranch,exchange:reply.exchange_id,financial,intent:reply.intent,branch:reply.scope?.branch_id,
                outlets:outletReport?(reply.scope?.outlets||[]).map(row=>String(row.branch_id)):undefined,
                rankingBranch:(dashboard || reply.ranking_export) && reply.scope?.branch_id,
                sections:dashboard && Array.isArray(reply.components)?reply.components:undefined,
                nodes:nodes.add(nodes.first().prev('.assist-saved-report'))};
            reportViews.set(reply,view);
            // Track the first node so removal covers the summary, links and cards.
            if(outletReport)nodes.first().addClass('assist-outlet-report');
            if(checkedReport)nodes.first().addClass('assist-checked-report');
            if((dashboard || outletReport || checkedReport) && nodes.length)downloadViews.set(nodes[0],view);
        }
        const titles=new Map();
        for(const [index,citation] of citations.entries()){
            if(used.size&&!used.has(index))continue;
            const title=String(citation?.title||'').trim().replace(/\s+/g,' ');
            if(!title)continue;
            const readable=/^[a-f0-9]{24}$/.test(citation.document_id) &&
                /^[a-f0-9]{64}$/.test(citation.source_version) && Number.isSafeInteger(citation.chunk);
            const key=readable?citation.document_id:title.toLowerCase();
            const publishedText=!readable && citations.length===1 && citation.central===true &&
                typeof reply.reference_text==='string' && reply.reference_text;
            if(!titles.has(key))titles.set(key,{title,citation,readable,publishedText});
        }
        if(!titles.size)return;
        const sources=$('<div class="assist-references">').appendTo(feed);
        $('<span>').text(i18n.t('lang_reference_title','Reference')).appendTo(sources);
        for(const {title,citation,readable,publishedText} of titles.values()){
            if(!readable && !publishedText){
                $('<span dir="auto">').text(title).appendTo(sources);
                continue;
            }
            const button=$('<button type="button" aria-haspopup="dialog">').html(icon('folder'))
                .on('click',function(){openSource(this,citation,publishedText);}).appendTo(sources);
            $('<span dir="auto">').text(title).appendTo(button);
        }
    }
    function reset() {
        reportWorkspace?.(false);
        salePicker=null;
        pendingCash=null;
        receiptContext=null;
        stopWatch();fileUrls.forEach(url=>URL.revokeObjectURL(url));fileUrls.clear();
        start.prop('hidden',false);title.empty().prop('hidden',true);
        turn++; cancelVoice(); conversation=null; sending=false; input.val('').trigger('input'); feed.empty();
        queue.length=0;queuePaused=false;editing=null;renderQueue();drawer(false);panel.find('.assist-file-popover').prop('hidden',true);composer.removeAttr('aria-busy');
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
    // Keep a single watch per visible chat. Closing the panel cancels the
    // timer and invalidates outstanding checks, including a late denial.
    let displayedAccess=null, accessTimer=null, checkingRevision=null;
    function discardChangedAccess(){
        const restore=panel[0].contains(document.activeElement);
        clearSession();
        if(restore)launcher.trigger('focus');
        PosnicPro.alert?.('error',i18n.t('lang_assist_reconnect','The shop, outlet or employee changed. Reconnect and check pending transactions before retrying.'));
    }
    function concealUnverifiedChat(){
        // Keep unsent drafts, but require a successful access check to show the chat again.
        const restore=panel[0].contains(document.activeElement);
        setOpen(false);
        if(restore)launcher.trigger('focus');
        PosnicPro.alert?.('error','Access could not be checked. Reopen AI Assist to try again.');
    }
    function watchAccess(){
        clearTimeout(accessTimer);
        if(displayedAccess && !panel.prop('hidden') && !document.hidden)
            accessTimer=setTimeout(checkDisplayedAccess,30000);
    }
    async function checkDisplayedAccess(){
        if(!displayedAccess || panel.prop('hidden') || document.hidden || checkingRevision===accessRevision)return;
        if(!feed.children().length && !recent.length && !historyList.children().length)return watchAccess();
        const revision=accessRevision;
        checkingRevision=revision;
        try{
            const result=await request('access?check=revision');
            if(revision===accessRevision && result.accessRevision!==displayedAccess)discardChangedAccess();
        }catch(error){
            if(revision!==accessRevision)return;
            if([401,403].includes(error.status))discardChangedAccess();
            else concealUnverifiedChat();
        }finally{
            if(checkingRevision===revision)checkingRevision=null;
            if(revision===accessRevision)watchAccess();
        }
    }
    document.addEventListener('visibilitychange',()=>{
        if(document.hidden)clearTimeout(accessTimer);
        else void checkDisplayedAccess();
    });
    // Explicit dismissal returns to the module that opened chat. Navigation
    // and session changes close silently and discard the old focus target.
    let chatOpener=null;
    function dismissChat(){
        const target=chatOpener;
        setOpen(false);
        if(target?.isConnected)target.focus();
        if(!target || document.activeElement!==target)launcher.trigger('focus');
    }
    function setOpen(open, opener=null) {
        // Reset a previous operator's hidden chat before the first access
        // request so the new cashier can open a clean chat in one click.
        if(open){
            visible();
            if(!featureEnabled)return;
        }
        chatOpener=open?opener:null;
        clearTimeout(accessTimer);
        reportWorkspace?.(false);
        for(const event of ['resize','scroll']){
            window.visualViewport?.[open?'addEventListener':'removeEventListener'](event,fitVisibleArea);
        }
        const revision=++accessRevision;
        panel.prop('hidden',!open); launcher.attr('aria-expanded',String(open));
        if (!open) {closePicker();panel.find('.assist-file-popover').prop('hidden',true);drawer(false);stopWatch();cancelVoice();return;}
        fitVisibleArea();
        loadOutletAccess(revision);
        input.trigger('focus');
    }
    function loadOutletAccess(revision){
        closePicker();
        if(displayedAccess)feed.css('visibility','hidden');
        access={};modelChoice='standard';modelTrigger.prop('disabled',true);updatePickers();
        recentActions.prop('hidden',true);
        feed.children('.assist-import-recovery').remove();
        feed.children('.assist-local-file').prop('hidden',true);
        const waiting='Checking access for this outlet…';
        const unavailable='Access could not be checked. Reopen AI Assist to try again.';
        lockFiles(waiting);lockMic(waiting);lockMode(waiting);
        refreshApprovalButtons();
        openingAccess=Promise.resolve(changingAccess).catch(()=>{}).then(()=>request('access')).then(data=>{
            if(revision!==accessRevision)return;
            if(displayedAccess && data.accessRevision!==displayedAccess)return discardChangedAccess();
            if(!currentChatSession())return;
            chatScope=data.operatorScope||null;
            displayedAccess=data.accessRevision||null;
            feed.css('visibility','');
            watchAccess();
            access=data;modelTrigger.prop('disabled',false);
            // The operator may already have opened History while access was loading.
            recentActions.prop('hidden',!data.cloud);
            if(data.cloud && pendingRefund)void pendingRefund.check();
            const available=new Set(modelOptions().map(([id])=>id));
            const saved=readChoice(modelPreferenceKey());
            modelChoice=available.has(saved)?saved:available.has(data.models?.defaultModel)?data.models.defaultModel:'standard';
            updatePickers();
            // Questions submitted during initial access loading use the first
            // resolved default, never a later change while waiting in line.
            if(queue.some(entry=>!entry.route)){
                for(const entry of queue)entry.route??=selectedRoute();
                renderQueue();
            }
            feed.children('.assist-local-file').prop('hidden',!data.cloud);
            if(data.cloud)showRecoveries(data.recoverableImports||[]);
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
            if(displayedAccess){
                if([401,403].includes(e.status))return discardChangedAccess();
                return concealUnverifiedChat();
            }
            lockFiles(unavailable);lockMic(unavailable);lockMode(unavailable);line(e.message);
        });
    }
    let featureEnabled=true;
    function clearSession(){
        chatUser=chatIdentity();
        chatScope=null;
        displayedAccess=null;
        feed.css('visibility','');
        scopeRevision++;
        pendingRefund=null;
        temporaryChoices.clear();
        reset();setOpen(false);access={};modelChoice='standard';updatePickers();
        resetSearch();historyRevision++;recent=[];search.val('');historyList.empty();
        $('.assist-history-settings [data-chat-rows],.assist-history-settings [data-chat-status]').empty();
        $('.assist-history-settings dialog[open]').each(function(){this.close();});
        $('#posnic_feedback_dialog').removeData('assistSubmit').removeData('assistPreview').trigger('posnic:feedback-reset');
    }
    // A storage update can arrive before the dashboard's change event.
    // Invalidate the entire old turn, including queued questions, on a switch.
    function currentChatSession(){
        if(branch===PosnicPro.local.get('branch_id_set') && sameOperator())return true;
        visible();
        return false;
    }
    function visible(){
        const active=PosnicPro.local.get('branch_id_set');if(active!==branch || !sameOperator()){
            branch=active;clearSession();
        }
        let prefs={};try { prefs=JSON.parse(PosnicPro.local.get('general_settings')||'{}')||{}; }catch{}
        const enabled= ![false,'false',0,'0'].includes(prefs.module_ai_assist_enable);
        launcher.prop('hidden',!enabled);
        if(!enabled && featureEnabled)clearSession();
        featureEnabled=enabled;
    }
    $(document).on('click','[data-open-assist]',function(){if(launcher.is(':visible'))setOpen(true,this);});
    launcher.on('click',()=>setOpen(panel.prop('hidden')));
    function drawer(open){
        if(!open){resetSearch();historyRevision++;}
        // A partial drawer must shield the checkout and composer underneath it.
        // Keep the header available for closing and resizing the workspace.
        if(open)closePicker();
        panel.children('.assist-start,.assist-feed,.assist-queue,form').prop('inert',open);
        panel.children('#assist-drawer,.assist-history-shade').prop('hidden',!open);
        panel.find('header [data-do=history],header [data-do=search]').attr({
            'aria-expanded':String(open),'aria-controls':'assist-drawer'
        });
    }
    panel.on('click','.assist-history-shade',()=>{drawer(false);input.trigger('focus');});
    function revealReceiptAction(node){
        if(!node?.isConnected || !feed[0].contains(node))return;
        const gap=node.getBoundingClientRect().bottom-feed[0].getBoundingClientRect().bottom;
        if(gap>-8)feed[0].scrollTop+=Math.ceil(gap+8);
    }
    function revealCompletedReceipt(status){
        const actions=status.next('.assist-record-actions')[0];
        // At high zoom the actions can fill a second row. Keep the focused
        // receipt number visible and let Tab reveal the next action.
        if(actions && status[0]===document.activeElement &&
            actions.getBoundingClientRect().bottom-status[0].getBoundingClientRect().top+16>feed[0].clientHeight){
            status[0].scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
            return;
        }
        revealReceiptAction(actions);
    }
    async function receiptPrint(host,receipt,revision,compact=false){
        const button=$('<button type="button" class="assist-print-action" data-pending-receipt>').appendTo(host);
        if(compact)button.addClass('assist-inline-action');
        const glyph=$('<span class="assist-print-icon">').html(icon('printer')).appendTo(button);
        const label=$('<strong>').text(compact?i18n.t('lang_print','Print'):i18n.t('lang_print_receipt','Print receipt')).appendTo(button);
        if(!compact)$('<span class="assist-print-number">').text(receipt.number).appendTo(button);
        refreshApprovalButtons();
        // The device can finish preparing a job after a same-window sign-in.
        // Check every destination and discard late acknowledgements or retry controls.
        const current=()=>revision===turn && currentChatSession() && button[0].isConnected;
        let printError;
        async function print(confirmed){
            if(!button.is('[data-pending-receipt]'))return;
            printError?.remove();
            printError=null;
            button.removeAttr('data-pending-receipt').prop('disabled',true);
            function pending(){button.attr('data-pending-receipt','');refreshApprovalButtons();}
            try{
                const data=await request('receipts/'+encodeURIComponent(receipt.id)+'/print',{confirmed});
                if(changingAccess)await changingAccess;
                if(!current())return;
                if(data.confirmationRequired||!access.cloud||access.mode==='read'||(!confirmed&&access.mode!=='auto')){pending();return;}
                if(!/^[a-f\d]{24}$/i.test(data.id) || data.id.toLowerCase()!==String(receipt.id).toLowerCase())
                    throw Error('Invalid receipt reference.');
                if(typeof PosnicPro.sales?.view?.printSale!=='function')
                    throw Error('Open Sales History to print this receipt.');
                const beforeDispatch=()=>{
                    if(!current() || panel.prop('hidden') || changingAccess ||
                       !access.cloud || access.mode==='read' || (!confirmed && access.mode!=='auto'))
                        throw Error('Printing stopped. Check your access before trying again.');
                };
                const result=await PosnicPro.sales.view.printSale(data.id,'sale',false,undefined,
                    {propagateFailure:true,preserveWorkspace:true,beforeDispatch});
                if(!current())return;
                if(result?.success!==true)throw Error('Print request unconfirmed. Check the printer before trying again.');
                button.addClass('assist-print-requested');
                glyph.html(icon('check'));
                label.text(i18n.t('lang_print_requested','Print requested'));
                if(confirmed)revealReceiptAction(button[0]);
            }catch(error){
                if(!current())return;
                if(error?.code==='PARTIAL_RECEIPT'){
                    button.addClass('assist-print-partial');
                    label.text(i18n.t('lang_check_printers','Check printers'));
                }else{
                    pending();
                    label.text(i18n.t('lang_retry_print','Retry print'));
                }
                printError=$('<small class="assist-print-error" role="alert">')
                    .text(error?.message || i18n.t('lang_print_failed','Print failed'))
                    .insertAfter(compact?host:button);
                revealReceiptAction(printError[0]);
            }
        }
        button.on('click',()=>print(true));
        if(receipt.auto)await print(false);
    }
    // Release the modal before navigating to a POS record or report.
    // Keep the conversation and leave modified clicks to the browser.
    feed.on('click','a[href^="#/returnreceivingreport/"],a[href="#/quotes"],a[href="#/stocklogs"],a[href="#/sales"],a[href^="#/sales/"],a.assist-page-link[href^="#/"],.assist-business-report a[href^="#/"]',function(event){
        if(event.isDefaultPrevented() || event.ctrlKey || event.metaKey || event.altKey ||
            event.shiftKey || event.button > 0 || this.target || this.hasAttribute('download'))return;
        if(this.matches('a.assist-page-link') || this.closest('.assist-business-report') ||
            /^#\/(?:quotes|stocklogs|returnreceivingreport\/[a-f0-9]{24}\/details|sales(?:\/[a-f0-9]{24})?)$/i.test(this.getAttribute('href')))setOpen(false);
    });
    function recordLink(host,href,label){
        return $('<a class="assist-inline-action">').attr('href',href).text(label).appendTo(host);
    }
    function saleActions(id,number,host=feed,auto=false){
        if(!/^[a-f\d]{24}$/i.test(id))return;
        const actions=$('<div class="assist-record-actions">').appendTo(host);
        recordLink(actions,'#/sales/'+id,i18n.t('lang_view','View'));
        const download=$('<button type="button" class="assist-inline-action">')
            .text(i18n.t('lang_download_pdf','Download PDF')).appendTo(actions);
        const generation=scopeRevision, outlet=String(branch);
        const current=()=>generation===scopeRevision && currentChatSession() && actions[0].isConnected &&
            outlet===String(PosnicPro.local.get('branch_id_set'));
        download.on('click',async()=>{
            if(download.prop('disabled') || !current())return;
            const status=actions.next('.assist-download-status').length ? actions.next() :
                $('<small class="assist-download-status" role="status">').insertAfter(actions);
            download.prop('disabled',true).attr('aria-busy','true');
            status.text(i18n.t('lang_preparing_pdf','Preparing PDF…'));
            try {
                const file=await new Promise((resolve,reject)=>PosnicPro.get({
                    url:'sales/salesPdf',responseType:'blob',data:{id}
                },resolve,reject));
                if(!current())return;
                if(file?.type?.split(';')[0]!=='application/pdf' || await file.slice(0,5).text()!=='%PDF-')
                    throw Error('Invalid PDF');
                if(!current())return;
                const url=URL.createObjectURL(file);
                const link=document.createElement('a');
                link.href=url;
                link.download='receipt-'+String(number||id).replace(/[^a-z0-9_-]+/gi,'-').slice(0,80)+'.pdf';
                document.body.appendChild(link);
                try {link.click();} finally {link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
                status.text(i18n.t('lang_receipt_download_started','Receipt download started.'));
            } catch(error) {
                if(current())status.text(error?.status===403 ?
                    i18n.t('lang_receipt_access_denied','You do not have access to this receipt.') :
                    i18n.t('lang_receipt_download_failed','Could not download this receipt. Check Sales History and try again.'));
            } finally {
                download.prop('disabled',false).removeAttr('aria-busy');
                if(current())revealReceiptAction(status[0]);
            }
        });
        receiptPrint(actions,{id,number,auto},turn,true);
    }
    // Only use this after the saved record or cancellation has been verified.
    function decisionResult(text,cancelled=false){
        const status=line(text).addClass('assist-decision-result').attr('role','status');
        status.wrapInner('<div class="assist-decision-copy">');
        if(!cancelled)status.prepend($('<span aria-hidden="true">').html(icon('check')));
        else status.addClass('is-cancelled');
        feed.scrollTop(feed[0].scrollHeight);
        return status;
    }
    function quotationResult(quotation){
        decisionResult('Quotation saved. Open Quotations to review and convert it at checkout.');
        draftLinks(feed,{quotation});
        feed.scrollTop(feed[0].scrollHeight);
    }
    function draftLinks(host,output){
        if(!output)return;
        const actions=$('<div class="assist-record-actions assist-draft-links">').appendTo(host);
        if(output.quotation?.id)recordLink(actions,'#/quotes/'+encodeURIComponent(output.quotation.id),i18n.t('lang_quotation_2','Quotation')+' '+(output.quotation.quote_id||''));
        for(const order of output.purchase_orders||[])recordLink(actions,'#/purchaseorders/'+encodeURIComponent(order.id),order.po_id||i18n.t('lang_purchase_orders','Purchase orders'));
    }
    const reportTables={
        category_performance:{url:'sales/categorySalesReportTable',fields:{name:'Category',item_quantity:'Quantity sold',total_amount:'Total'}},
        payment_mix:{allocations:true}
    };
    function csvRow(values, signedAmounts){
        return values.map((value,index)=>{
            let text=String(value??'');
            // Keep verified fixed-point losses at the original precision.
            const loss=signedAmounts instanceof Set && signedAmounts.has(index) && /^-\d+(?:\.\d{1,4})?$/.test(text);
            if(!loss && typeof value==='string'&&/^\s*[=+@-]|^[\t\r\n]/.test(text))text="'"+text;
            return '"'+text.replace(/"/g,'""')+'"';
        }).join(',')+'\r\n';
    }
    // A report can stay open while receipts change. Verify each currency
    // independently and save only after the last page agrees with the report.
    function salesExportChanged(){
        throw Error(i18n.t('lang_assist_sales_export_changed',
            'Sales changed or the download is incomplete. Run the sales report again.'));
    }
    function salesExportCheck(expected) {
        const changed=salesExportChanged;
        const totals = new Map();
        if (expected != null) {
            if (!Array.isArray(expected)) changed();
            for (const row of expected) {
                if (typeof row?.currency !== 'string' || totals.has(row.currency) ||
                    !Number.isSafeInteger(row.bills) || row.bills <= 0 ||
                    !Number.isInteger(row.digits) || row.digits < 0 || row.digits > 4 ||
                    typeof row.amount !== 'string' || !/^\d+(?:\.\d+)?$/.test(row.amount) ||
                    Number(row.amount).toFixed(row.digits) !== row.amount) changed();
                totals.set(row.currency,{left:row.bills, digits:row.digits, units:BigInt(row.amount.replace('.',''))});
            }
        }
        let previous = '';
        return page => {
            if (!Array.isArray(page?.rows) || page.rows.length > 100 ||
                (page.after != null && (page.rows.length !== 100 || page.after !== page.rows.at(-1)?._id))) changed();
            for (const row of page.rows) {
                if (typeof row?._id !== 'string' || !/^[a-f0-9]{24}$/.test(row._id) || row._id <= previous ||
                    !Number.isFinite(row.amount) || row.amount < 0 || row.amount >= 1e21) changed();
                previous = row._id;
                if (expected == null) continue;
                const bucket = totals.get(row.currencyCode || page.currency || '');
                if (!bucket || --bucket.left < 0) changed();
                const amount = row.amount.toFixed(bucket.digits);
                if (Number(amount) !== row.amount) changed();
                bucket.units -= BigInt(amount.replace('.',''));
            }
            if (!page.after && Array.from(totals.values()).some(v=>v.left || v.units !== 0n)) changed();
        };
    }

    async function exportPaymentDetails(report,current){
        const scope=report.scope,parts=['\uFEFF',csvRow(['Receipt','Currency','Payment method','Amount'])];
        const changed=salesExportChanged;
        const balances=new Map();
        const key=(code,method)=>JSON.stringify([code,method.trim().toLowerCase()]);
        const units=(amount,digits)=>{
            if(typeof amount!=='string'||!/^\d+(?:\.\d+)?$/.test(amount)||Number(amount).toFixed(digits)!==amount)changed();
            return BigInt(amount.replace('.',''));
        };
        for(const view of report.presentations||[report.presentation]){
            if(!view||!Number.isInteger(view.currencyDigits)||view.currencyDigits<0||view.currencyDigits>4)changed();
            for(const [method,amount] of view.rows){
                const id=key(view.currency,method);
                if(balances.has(id))changed();
                balances.set(id,{digits:view.currencyDigits,left:units(amount,view.currencyDigits)});
            }
        }
        const checkPage=salesExportCheck();
        let after=null,count=0;
        do{
            const page=await request('reports/sales',{report_branch:scope.branch_id,from:scope.from,to:scope.to,payment_details:true,after});
            if(!current())return 0;
            checkPage(page);
            for(const row of page.rows){
                const code=row.currencyCode||page.currency||'Outlet currency';
                if(!Array.isArray(row.allocations)||!row.allocations.length)changed();
                for(const entry of row.allocations){
                    const balance=balances.get(key(code,entry.method));
                    if(!balance)changed();
                    balance.left-=units(entry.amount,balance.digits);
                    parts.push(csvRow([row.sales_id??row._id,code,entry.method,entry.amount]));
                    count++;
                }
            }
            after=page.after;
        }while(after);
        if(Array.from(balances.values()).some(b=>b.left!==0n))changed();
        if(count)await current.saveCsv(parts,'payment_mix-'+scope.to.slice(0,10));
        return count;
    }
    async function exportReport(report,current){
        const scope=report.scope,table=reportTables[report.intent];
        if(table?.allocations)return exportPaymentDetails(report,current);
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
            const checkPage=salesExportCheck(report.sales_export.totals);
            let after=null;
            do{
                const page=await request('reports/sales',{report_branch:scope.branch_id,from:scope.from,to:scope.to,tender:report.sales_export.tender,after});
                if(!current())return;
                checkPage(page);
                const dates=new Intl.DateTimeFormat('sv-SE',{timeZone:page.timezone,dateStyle:'short',timeStyle:'medium'});
                for(const row of page.rows){
                    const items=row.items?.length?row.items:[{}];
                    items.forEach((item,i)=>parts.push(csvRow([row.sales_id||row._id,dates.format(new Date(row.date)),row.currencyCode || page.currency,item.name,item.sku,item.qty,item.price,item.total,i===0?row.amount:''])));
                }
                count+=page.rows.length;after=page.after;
            }while(after);
        }
        if(!count)return 0;
        await current.saveCsv(parts,[table?report.intent:'sales',report.period||'report',scope.to.slice(0,10)].join('-'));
        return count;
    }
    async function exportOutstandingOrders(branch,current,window){
        const parts=['\uFEFF'], seen=new Set();
        let total;
        for(let page=1; ;page++){
            const data=await request('reports/purchase-orders',{report_branch:branch,page,delivery_window:window});
            if(!current())return 0;
            if(page===1){total=data.total;parts.push(csvRow(data.columns));}
            if(data.total!==total || (!data.rows.length && seen.size<total))
                throw Error('The purchase order list changed. Run the report again.');
            data.rows.forEach((row,index)=>{
                const id=data.orderIds[index];
                if(seen.has(id))throw Error('The purchase order list changed. Run the report again.');
                seen.add(id);parts.push(csvRow(row));
            });
            if(seen.size>=total)break;
        }
        if(seen.size)await current.saveCsv(parts,'outstanding-purchase-orders');
        return seen.size;
    }
    const fieldReviews=new Set(['missing_selling_prices','missing_purchase_costs','missing_product_images','incomplete_catalog']);
    function catalogSnapshot(report) {
        if(!window.crypto?.subtle)throw Error('Use a secure POS connection to verify this report.');
        const view=report.presentation;
        const pricing=report.intent==='margin_review';
        const stock=['negative_stock','stock_quantity','zero_stock','out_of_stock'].includes(report.intent);
        const fields=fieldReviews.has(report.intent);
        const {count,digits}=fields?{count:view.catalogCount}:stock?{count:view.stockCount}:pricing?view.marginScenario:view.valuation;
        const preview=new Map(view.itemIds.map((id,i)=>[id,view.rows[i]]));
        const changed=()=>{throw Error(pricing?'Prices changed. Run the pricing review again.':'Inventory changed. Run the report again before downloading.');};
        let previous='', seen=0;
        return async page=>{
            if(!Array.isArray(page.rows) || page.rows.length!==Math.min(200,count-seen) ||
                !page.rows.length || JSON.stringify(page.columns)!==JSON.stringify(view.columns) ||
                !((stock || fields) ? Array.isArray(page.itemIds) && page.itemIds.length===page.rows.length &&
                    page.itemIds.every(id=>/^[a-f0-9]{24}$/.test(id)) : catalogRows(page,digits,pricing)))changed();
            const pairs=page.itemIds.map((id,i)=>{
                if(id<=previous)changed();
                previous=id;
                const row=page.rows[i];
                if(preview.has(id)){
                    if(JSON.stringify(row)!==JSON.stringify(preview.get(id)))changed();
                    preview.delete(id);
                }
                return [id,row];
            });
            seen+=pairs.length;
            if(seen<count ? page.after!==previous : page.after!=null || preview.size)changed();
            const bytes=new TextEncoder().encode(JSON.stringify([page.columns,pairs]));
            const digest=await window.crypto.subtle.digest('SHA-256',bytes);
            if(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')!==page.pageHash)changed();
        };
    }
    async function exportCatalog(report,current,collect){
        const pricing=report.intent==='margin_review';
        if(pricing && !report.presentation?.marginScenario)throw Error('Run the pricing review again to verify current prices.');
        const stock=['negative_stock','stock_quantity','zero_stock','out_of_stock'].includes(report.intent);
        if(stock && !Number.isSafeInteger(report.presentation?.stockCount))throw Error('Run the inventory report again.');
        const fields=fieldReviews.has(report.intent);
        if(fields && (!Number.isSafeInteger(report.presentation?.catalogCount) ||
            report.presentation.catalogCount<1 || report.presentation.itemIds?.length!==Math.min(50,report.presentation.catalogCount) ||
            report.presentation.rows?.length!==report.presentation.itemIds.length ||
            report.pageHashes?.length!==Math.ceil(report.presentation.catalogCount/200)))
            throw Error('Run the catalog review again before downloading.');
        const verify=(fields || stock || pricing || (report.intent==='stock_valuation' && report.presentation?.valuation)) && catalogSnapshot(report);
        const parts=['\uFEFF'];
        let count=0, after=null, roleScope, pageIndex=0;
        do {
            const page=await request('reports/catalog',{report_branch:report.catalog_branch,intent:report.intent,after,gaps:report.gaps,quantity:report.intent==='stock_quantity'?report.quantity:undefined,category:report.category,bps:report.bps,stockLocale:report.stockLocale});
            if(!current())return 0;
            // A permitted quantity export may be the first response after a role change.
            if(page.costVisible===false){
                const view=reportViews.get(report);
                if(view?.actions?.[0].isConnected){
                    applyCatalogRestriction('costs');
                    if(view.financial)return 0;
                }
            }
            if((fields || stock || ['stock_valuation','margin_review'].includes(report.intent)) && (!page.pageHash || page.pageHash!==report.pageHashes?.[pageIndex++] ||
                Boolean(page.after)!==(pageIndex<report.pageHashes.length)))
                throw Error(report.intent==='margin_review'?'Prices changed. Run the pricing review again.':'Inventory changed. Run the report again before downloading.');
            if(verify){
                await verify(page);
                if(!current())return 0;
            }
            if(count && roleScope!==page.costVisible)throw Error('Report access changed. Run the report again.');
            if(!count){parts.push(csvRow(page.columns));roleScope=page.costVisible;}
            if(collect)collect(page);
            else for(const row of page.rows)parts.push(csvRow(row));
            count+=page.rows.length;
            after=page.after;
        }while(after);
        if(count && !collect)await current.saveCsv(parts,report.intent);
        return count;
    }
    async function saveCsv(parts,name){
        const url=URL.createObjectURL(new Blob(parts,{type:'text/csv;charset=utf-8'}));
        const link=document.createElement('a');link.href=url;
        link.download=name.replace(/[^a-z0-9_-]/gi,'-')+'.csv';
        let unsubscribe,timeout;
        try{
            const done=window.electronAPI?.watchCsv && new Promise(resolve=>{
                unsubscribe=window.electronAPI.watchCsv(url.slice(url.lastIndexOf('/')+1),resolve);
                timeout=setTimeout(()=>resolve('unknown'),300000);
            });
            document.body.appendChild(link);
            link.click();
            if(done){
                const state=await done;
                if(state==='cancelled')throw Object.assign(Error('CSV save cancelled.'),{cancelled:true});
                if(state==='unknown')throw Error('Save status unknown. Check the destination before retrying.');
                if(state!=='completed')throw Error('CSV save interrupted. Try again.');
            }
        }finally{
            clearTimeout(timeout);
            unsubscribe?.();
            link.remove();
            setTimeout(()=>URL.revokeObjectURL(url),60000);
        }
    }
    function stockChoices(report,revision,chatId){
        if(!report.stock_choices?.length)return;
        const choices=$('<div class="assist-record-actions" role="group" aria-label="Matching stock items" data-t-aria-label="lang_matching_stock_items">').appendTo(feed);
        for(const item of report.stock_choices){
            $('<button type="button" class="assist-inline-action">').text(item.label).appendTo(choices).on('click',()=>{
                if(revision!==turn || conversation!==chatId)return;
                if(capture || pendingCash?.awaitingResolution())return;
                choices.remove();
                enqueue({text:item.prompt,movementItemId:item.item_id});
                renderQueue();drain();
            });
        }
    }
    function settlementActions(report){
        const revision=scopeRevision;
        const branch=report.scope.branch_id;
        const card=$('<section class="assist-business-report assist-settlements">').appendTo(feed);
        const current=()=>revision===scopeRevision && card[0].isConnected && String(PosnicPro.local.get('branch_id_set'))===branch;
        const fields=['receipt','method','currency','net','fee'];
        $('<h3>').text(i18n.t('lang_compare_settlements', 'Compare settlements')).appendTo(card);
        $('<p>').text(i18n.t('lang_use_one_row_per_receipt_and_method_card_or', 'Use one row per receipt and method (Card or UPI).')).appendTo(card);
        $('<small>').text('CSV · 500 payments max · 500 KB').appendTo(card);
        const actions=$('<div class="assist-record-actions">').appendTo(card);
        const file=$('<input type="file" accept=".csv,text/csv" hidden>').appendTo(card);
        const choose=$('<button type="button">').text(i18n.t('lang_choose_csv', 'Choose CSV')).appendTo(actions).on('click',()=>file[0].click());
        $('<button type="button">').text(i18n.t('lang_get_template', 'Get template')).appendTo(actions).on('click',async()=>{
            try{await saveCsv(['\uFEFF',csvRow(fields)],'settlement-template');}
            catch(error){status.text(error.message);}
        });
        const status=$('<p role="status">').text(i18n.t('lang_use_net_deposits_after_fees_enter_0_for_no', 'Use net deposits after fees. Enter 0 for no fee.')).appendTo(card);
        const submit=$('<button type="button" class="assist-compare-payments" disabled>').text(i18n.t('lang_compare_payments', 'Compare payments')).appendTo(actions);
        let entries;
        file.on('change',async()=>{
            entries=null;
            submit.prop('disabled',true);
            const source=file[0].files[0];
            if(!source)return;
            file.val('');
            choose.prop('disabled',true);
            try{
                if(source.size>512000 || !/\.csv$/i.test(source.name))throw Error('Choose a CSV up to 500 KB.');
                const {rows}=csvSheet(await source.text());
                if(!current())return;
                const headers=rows.shift()?.map(v=>v.trim().toLowerCase())||[];
                const cols=fields.map(k=>headers.indexOf(k));
                if(cols.some((n,i)=>n<0||headers.lastIndexOf(fields[i])!==n))throw Error('Use each template heading once.');
                if(!rows.length||rows.length>500)throw Error('Choose a CSV with 1 to 500 payments.');
                entries=rows.map((row,i)=>{
                    if(row.length!==headers.length)throw Error('Check row '+(i+2)+'. Expected '+headers.length+' columns and found '+row.length+'.');
                    return cols.map(n=>row[n]);
                });
                status.removeAttr('data-error').text(source.name+' · '+entries.length+' payments ready for review.');
                submit.prop('disabled',false);
            }catch(e){status.attr('data-error','true').text(e.message);}
            finally{choose.prop('disabled',false);}
        });
        submit.on('click',async()=>{
            if(!current()||!entries)return;
            actions.find('button').prop('disabled',true);
            status.text('Comparing payments…');
            try{
                const view=await request('reports/settlements',{report_branch:branch,entries});
                if(!current())return;
                entries=null;
                status.text(i18n.t('lang_comparison_finished_choose_another_csv_to', 'Comparison finished. Choose another CSV to run again.'));
                businessReport(view,report.scope,true);
                feed[0].lastElementChild?.scrollIntoView({block:'start'});
            }catch(e){if(current())status.text(e.message);}
            finally{actions.find('button').prop('disabled',false);submit.prop('disabled',!entries);}
        });
    }
    function hasSchedulePreview(report){
        return report.intent==='schedule_setup' && report.schedule_setup && report.link==='#/settings/ai' &&
            report.schedule_preview?.title && report.schedule_preview.description && report.schedule_preview.cadence;
    }
    function scheduleReview(report){
        const draft=report.schedule_setup, preview=report.schedule_preview, generation=scopeRevision;
        const card=$('<section class="assist-schedule" aria-label="Schedule review" data-t-aria-label="lang_schedule_review">').appendTo(feed);
        if(hasSchedulePreview(report)){
            $('<span>').text(i18n.t('lang_draft', 'Draft')).appendTo(card);
            $('<strong>').text(preview.title).appendTo(card);
            $('<p>').text(preview.description).appendTo(card);
            const list=$('<dl>').appendTo(card);
            for(const [name,value] of [['Check',preview.cadence],['Time zone',draft.timezone],
                ['Delivery',draft.account_email_only?'Your account email':'Choose a recipient in settings']]){
                $('<dt>').text(name).appendTo(list);
                $('<dd>').text(value).appendTo(list);
            }
        }
        const status=$('<p role="status">').appendTo(card);
        if(!hasSchedulePreview(report)) status.text(i18n.t('lang_review_and_save_in_settings_to_start_deliv', 'Review and save in settings to start delivery.'));
        recordLink(card,report.link,i18n.t('lang_review_schedule','Review schedule')).on('click',event=>{
            if(generation!==scopeRevision || !draft.branch_id || String(PosnicPro.local.get('branch_id_set'))!==String(draft.branch_id)){
                event.preventDefault();
                status.text(i18n.t('lang_your_sign_in_or_outlet_changed_request_a_n', 'Your sign-in or outlet changed. Request a new schedule here.'));
                return;
            }
            PosnicPro.pendingAssistSchedule={...draft,schedule_request_id:report.schedule_request_id};
            setOpen(false);
            if(location.hash===report.link) PosnicPro.settings.openSection('ai');
        });
    }
    function purchaseExportViews(report){
        const views=report.presentations ?? [report.presentation];
        const expected=['supplier_performance','late_suppliers'].includes(report.intent)?2:1;
        if(!report.scope?.branch_id || !/^[a-f0-9]{64}$/.test(report.purchase_export?.check) ||
           !Array.isArray(views) || views.length!==expected || !views.every(v=>v?.version===1 &&
             Array.isArray(v.columns) && v.columns.length>=2 && v.columns.length<=8 &&
             v.columns.every(c=>typeof c==='string') && Array.isArray(v.rows) && v.rows.length>0 &&
             v.rows.every(row=>Array.isArray(row) && row.length===v.columns.length &&
               row.every(value=>value===null || typeof value==='string' || Number.isFinite(value)))))return [];
        return views;
    }
    async function verifiedPurchaseRows(report,index,filter,current){
        if(!current())return [];
        const original=purchaseExportViews(report);
        const selected=filter?.indices();
        const {window,repeat,check}=report.purchase_export;
        const verified=await request('reports/purchase-review',{
            report_branch:report.scope.branch_id,intent:report.intent,window,repeat,check
        });
        if(!current())return [];
        if(!original[index] || verified?.check!==check || verified.period!==report.period ||
           JSON.stringify(verified.views)!==JSON.stringify(original))
            throw Error('Report details could not be verified. Run the report again.');
        if(filter && JSON.stringify(selected)!==JSON.stringify(filter.indices()))
            throw Error('The filter changed. Download the new selection again.');
        const rows=verified.views[index].rows;
        return selected?selected.map(i=>rows[i]):rows;
    }
    // Check each statement against the displayed figures and independently
    // reproduce the server fingerprint before writing any CSV bytes.
    async function verifyEarnings(report,file) {
        const fail=()=>{throw Error('The earnings figures could not be verified. Run the report again.');};
        const {branch_id,from,to}=report.scope;
        const {gross,damage,check}=report.earnings_export;
        if(typeof gross!=='boolean' || gross!==(report.intent==='gross_profit') ||
           (damage!==undefined && (damage!==true || gross)) || !file || file.check!==check ||
           !Array.isArray(file.rows) || !file.rows.length)fail();
        const views=report.presentations||[report.presentation];
        const seen=new Set();
        for(const row of file.rows){
            if(!Array.isArray(row) || row.length!==(gross?7:damage?10:9))fail();
            const [code,bills,returns,tax,revenue,cogs,profit]=row;
            if(typeof code!=='string' || !code || seen.has(code) || !Number.isSafeInteger(bills) || bills<0)fail();
            seen.add(code);
            const matches=views.filter(view=>view?.title?.endsWith(' · '+code));
            if(matches.length!==1)fail();
            const view=matches[0],digits=view.currencyDigits;
            if(!Number.isInteger(digits) || digits<0 || digits>4)fail();
            const pattern=new RegExp('^-?(?:0|[1-9][0-9]*)'+(digits?'\\.[0-9]{'+digits+'}':'')+'$');
            const minor=(value,signed=false)=>{
                if(typeof value!=='string' || value.length>24 || !pattern.test(value) || (!signed && value.startsWith('-')))fail();
                return BigInt(value.replace('.',''));
            };
            const same=(pairs,label,value)=>{
                const fields=pairs?.filter(pair=>pair[0]===label);
                if(fields?.length!==1 || fields[0][1]!==value)fail();
            };
            minor(returns);
            minor(tax);
            if(minor(revenue)-minor(cogs)!==minor(profit,true))fail();
            const simple=report.intent==='profit';
            same(view.stats,'Bills',String(bills));
            same(view.rows,simple?'Sales revenue':'Sales before tax',revenue);
            same(view.rows,'Cost of goods sold',cogs);
            same(report.intent==='financial_summary'?view.rows:view.stats,'Gross profit',profit);
            if(!simple){
                same(view.stats,'Sales tax excluded',tax);
                same(view.stats,'Returns deducted',returns);
            }
            if(!gross){
                const [expenses,net]=row.slice(-2);
                const loss=damage?minor(row[7]):0n;
                const excluded=expenses==='Excluded by outlet';
                if(minor(profit,true)-loss-(excluded?0n:minor(expenses))!==minor(net,true))fail();
                if(loss)same(view.rows,'Damaged returns',row[7]);
                else if(view.rows.some(r=>r[0]==='Damaged returns'))fail();
                if(!excluded)same(view.rows,'Cash book expenses',expenses);
                else if(view.rows.some(r=>r[0]==='Cash book expenses'))fail();
                same(view.stats,'Net profit',net);
                if(!simple)same(view.rows,'Net profit',net);
            }
        }
        if(!window.crypto?.subtle)throw Error('Use a secure POS connection to verify this report.');
        const bytes=new TextEncoder().encode(JSON.stringify([branch_id,from,to,gross,file.rows]));
        const digest=await window.crypto.subtle.digest('SHA-256',bytes);
        if(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')!==check)fail();
    }
    function reportActions(report,saved=false){
        if(report.intent==='purchase_receive' || !consistentStockAge(report) || !consistentQuoteFunnel(report) || !consistentProfit(report) || !consistentForecast(report) || !consistentSalesTrend(report))return;
        if(report.intent==='settlement_review' && report.scope?.branch_id)return settlementActions(report);
        // Registered outlet reports can point to a known workspace. Never
        // navigate to a provider-supplied URL or use its text as markup.
        if(report.workspace==='items' && report.scope?.branch_id && report.presentation){
            recordLink($('<div class="assist-record-actions">').appendTo(feed),'#/items',i18n.t('lang_items','Items'));
            return;
        }
        if(report.intent==='schedule_management' && report.schedule_owner && report.link==='#/settings/ai'){
            const generation=scopeRevision, owner=report.schedule_owner;
            const controls=$('<div class="assist-record-actions">').appendTo(feed);
            recordLink(controls,report.link,'Manage schedules').on('click',event=>{
                if(generation!==scopeRevision || String(PosnicPro.local.get('branch_id_set'))!==owner.branch_id){
                    event.preventDefault();
                    controls.empty().text(i18n.t('lang_the_active_outlet_changed_ask_for_your_sch', 'The active outlet changed. Ask for your schedules again.'));
                    return;
                }
                delete PosnicPro.pendingAssistSchedule;
                PosnicPro.pendingScheduleOwner=owner;
                setOpen(false);
                if(location.hash===report.link)PosnicPro.settings.openSection('ai');
            });
            return;
        }
        if(report.intent==='schedule_setup' && report.schedule_setup && report.link==='#/settings/ai'){
            scheduleReview(report);
            return;
        }
        if(!saved && report.intent==='help' && report.approval_picker===true && access.cloud){
            const generation=scopeRevision;
            $('<button type="button" class="assist-choose-file" data-assist-approval-picker aria-expanded="false" aria-haspopup="dialog">')
                .text(i18n.t('lang_assist_approval_mode','Approval mode')).appendTo(feed)
                .on('click',function(){
                    if(generation!==scopeRevision || !currentChatSession() || !access.cloud || changingAccess || accessTrigger.prop('disabled'))return;
                    showPicker('access',$(this));
                });
            return;
        }
        if(report.backup_action==='local' && window.electronAPI){
            recordLink($('<div class="assist-record-actions">').appendTo(feed),'#/settings/backups',i18n.t('lang_desktop_backups','Backup & Recovery'));
            return;
        }
        if(report.backup_action==='support'){
            $('<button type="button" class="assist-choose-file" data-assist-support>').text(i18n.t('lang_help_feedback','Help & feedback')).appendTo(feed);
            return;
        }
        if(['expense_categories','expense_comparison','expense_outliers'].includes(report.intent) && report.link==='#/expenses'){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            recordLink(actions,'#/expenses','Open Cash Book');
            if(report.expense_export && report.scope?.branch_id)downloadButton(actions,report.scope.branch_id,async current=>{
                const verified=await request('reports/expenses',{report_branch:report.scope.branch_id,intent:report.intent,
                    period:report.period,expense_category:report.scope.expense_category,expense_window:report.scope.expense_window,check:report.expense_export});
                if(!current())return 0;
                const {view,scope,check,summary}=verified||{};
                if(check!==report.expense_export || scope?.branch_id!==report.scope.branch_id || !Array.isArray(view?.rows) || !view.rows.length)
                    throw Error('Run the expense report again.');
                const dates=[scope.from,scope.to,scope.previous_from||'',scope.previous_to||'',scope.timezone];
                const lines=view.rows.map(row=>csvRow([...row.map((v,i)=>i===4 && /^-\d+(\.\d+)?$/.test(v)?Number(v):v),...dates]));
                await current.saveCsv(['\uFEFF',csvRow([...view.columns,'From UTC','To UTC','Previous from UTC','Previous to UTC','Outlet time zone']),
                    ...lines,'\r\n',csvRow(['Summary',summary]),csvRow(['Note',view.note])],report.intent);
                return lines.length;
            });
            return;
        }
        if(['open_accounts','payable_ageing','receivable_ageing'].includes(report.intent) && report.scope?.branch_id && report.presentation){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            if(report.intent!=='payable_ageing')recordLink(actions,'#/invoices','Invoices');
            if(report.intent!=='receivable_ageing')recordLink(actions,'#/receivings','Purchases');
            if(report.accounts_export)downloadButton(actions,report.scope.branch_id,async current=>{
                const verified=await request('reports/accounts',{report_branch:report.scope.branch_id,intent:report.intent,check:report.accounts_export});
                if(!current())return 0;
                const view=verified?.view;
                if(verified?.check!==report.accounts_export || !Array.isArray(view?.rows) || !view.rows.length)throw Error('Run the balance report again.');
                const lines=view.rows.map(row=>csvRow([...row,verified.asOf,verified.timezone]));
                await current.saveCsv(['\uFEFF',csvRow([...view.columns,'Verified UTC','Outlet time zone']),...lines,'\r\n',
                    csvRow(['Coverage',verified.coverage]),csvRow(['Note',view.note])],report.intent);
                return lines.length;
            });
            return;
        }
        if(report.intent==='supplier_balances' && report.link==='#/receivings'){
            const actions=reportControls(report);
            recordLink(actions,report.link,i18n.t('lang_purchases','Purchases'));
            if(!report.scope?.selected && report.presentation?.rows?.length && report.scope?.signature && report.scope?.branch_id)
                downloadButton(actions,report.scope.branch_id,async current=>{
                    const data=await request('reports/supplier-balances',{report_branch:report.scope.branch_id,signature:report.scope.signature,...(report.scope.supplier?{supplier:report.scope.supplier}:{})});
                    if(!current() || !data.rows.length)return 0;
                    await current.saveCsv(['\uFEFF',csvRow(data.columns),...data.rows.map(row=>csvRow(row))],'supplier-balances');
                    return data.rows.length;
                });
            return;
        }
        if(['supplier_terms','alternative_suppliers','supplier_prices','cheapest_supplier','purchase_increases'].includes(report.intent) && report.link==='#/receivings'){
            const actions=reportControls(report);
            recordLink(actions,report.link,i18n.t('lang_purchases','Purchases'));
            if(report.presentation?.rows?.length && report.scope?.signature && report.scope?.branch_id){
                const download=monthly=>async current=>{
                    const data=await request('reports/supplier-prices',{report_branch:report.scope.branch_id,product:report.scope.product,
                        intent:report.intent,period:report.period,signature:report.scope.signature,monthly});
                    if(!current() || !data.rows.length)return 0;
                    await current.saveCsv(['\uFEFF',csvRow(data.columns),...data.rows.map(row=>csvRow(row))],monthly?'monthly-prices':'supplier-prices');
                    return data.rows.length;
                };
                downloadButton(actions,report.scope.branch_id,download(false));
                if(report.presentations?.length>1)
                    downloadButton(actions,report.scope.branch_id,download(true),i18n.t('lang_download_monthly_csv','Download monthly CSV'));
            }
            return;
        }
        if(['supplier_performance','late_suppliers'].includes(report.intent) && report.scope){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            recordLink(actions,'#/purchaseorders','Purchase orders');
            const exportViews=purchaseExportViews(report);
            if(!exportViews.length && Array.isArray(report.presentations) && report.presentations.some(v=>v?.rows?.length))
                $('<small role="status">').text(i18n.t('lang_run_the_report_again_to_verify_these_rows', 'Run the report again to verify these rows before downloading.')).appendTo(actions);
            for(const [i,view] of exportViews.entries()){
                if(!view.rows?.length)continue;
                const filter=filteredReports.get(view);
                const label=i?'Delivery records CSV':'Supplier summary CSV';
                downloadButton(actions,report.scope.branch_id,async current=>{
                    if(!current())return 0;
                    const rows=await verifiedPurchaseRows(report,i,filter,current);
                    if(rows.length)await current.saveCsv(['\uFEFF',csvRow(['Due period',...view.columns]),...rows.map(row=>csvRow([report.period,...row]))],
                        i?'delivery_records':'supplier_performance');
                    return rows.length;
                },label);
                const button=actions.find('button').last();
                filter?.card.find('input[type=search]').on('input',()=>{
                    const count=filter.indices().length;
                    button.prop('hidden',!count).text(count===view.rows.length?label:label+' ('+count+')');
                    button.next('[role=status]').empty();
                });
            }
            return;
        }
        if(['order_match','order_exceptions'].includes(report.intent) && report.scope){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            recordLink(actions,'#/purchaseorders','Purchase orders');
            recordLink(actions,'#/receivings','Purchases');
            if(!purchaseExportViews(report).length){
                if(report.presentation?.rows?.length)
                    $('<small role="status">').text(i18n.t('lang_run_the_report_again_to_verify_these_rows', 'Run the report again to verify these rows before downloading.')).appendTo(actions);
                return;
            }
            {
                const filter=filteredReports.get(report);
                const search=filter?.card.find('input[type=search]');
                downloadButton(actions,report.scope.branch_id,async current=>{
                    if(!current())return 0;
                    const {columns}=report.presentation;
                    const selected=await verifiedPurchaseRows(report,0,filter,current);
                    if(selected.length)await current.saveCsv(['\uFEFF',csvRow(columns),...selected.map(row=>csvRow(row))],'purchase_order_checks');
                    return selected.length;
                },'Download review CSV');
                const button=actions.find('button').last();
                search?.on('input',()=>{
                    const count=filter.indices().length;
                    button.prop('hidden',!count).text(search.val().trim()?'Download filtered CSV':'Download review CSV');
                    actions.find('[role=status]').empty();
                });
            }
            return;
        }
        if(report.intent==='outstanding_orders' && report.link==='#/purchaseorders'){
            const actions=reportControls(report);
            recordLink(actions,report.link,i18n.t('lang_purchase_orders','Purchase orders'));
            if(Array.isArray(report.presentation?.rows) && report.presentation.rows.length && report.scope?.branch_id)
                downloadButton(actions,report.scope.branch_id,current=>exportOutstandingOrders(report.scope.branch_id,current,report.scope.delivery_window));
            return;
        }
        if(report.intent==='purchase_return_review'){
            const form = /^#\/receivings\/[0-9a-f]{24}\/return$/i.test(report.link);
            if(form && !saved){
                // A typed follow-up can replace the earlier form link for this receipt.
                feed.find('a.assist-inline-action').filter(function(){return this.getAttribute('href')===report.link;}).remove();
            }
            if(form || report.link==='#/receivings')
                recordLink($('<div class="assist-record-actions">').appendTo(feed),report.link,form ? (report.purchase_return_token ? i18n.t('lang_change_return_quantities','Change return quantities') : i18n.t('lang_review_purchase_return','Review purchase return')) : i18n.t('lang_purchases','Purchases'));
            return;
        }
        if(report.intent==='tax_payable' && report.link==='#/taxpayable'){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            recordLink(actions,report.link,'View Tax Payable');
            if(report.tax_export && report.scope?.branch_id)downloadButton(actions,report.scope.branch_id,async current=>{
                const {branch_id,from,to}=report.scope;
                const verified=await request('reports/tax',{report_branch:branch_id,from,to,period:report.period,check:report.tax_export});
                if(!current())return 0;
                const view=verified?.view;
                if(verified?.check!==report.tax_export || !Array.isArray(view?.rows) || !view.rows.length ||
                    !Array.isArray(view.stats) || verified.scope?.branch_id!==branch_id)throw Error('Run the tax report again.');
                const lines=view.rows.map(row=>csvRow([...row,view.currency,from,to,verified.scope.timezone]));
                const totals=view.stats.map(([name,value])=>csvRow([name,value,view.currency]));
                await current.saveCsv(['\uFEFF',csvRow([...view.columns,'Currency','From UTC','To UTC','Outlet time zone']),
                    ...lines,'\r\n',csvRow(['Report total','Amount','Currency']),...totals,csvRow([view.note])],'tax-payable');
                return lines.length;
            });
            return;
        }
        if(report.intent==='cash_flow' && report.flow_export && report.scope?.branch_id){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            downloadButton(actions,report.scope.branch_id,async current=>{
                const {branch_id,from,to,timezone}=report.scope;
                const verified=await request('reports/cash-flow',{report_branch:branch_id,from,to,check:report.flow_export});
                if(!current())return 0;
                const headings=['Currency','Sales collections','Supplier payments','Cash Book credits','Cash Book debits','Money in','Money out','Net flow'];
                if(verified?.check!==report.flow_export || !Array.isArray(verified.rows) || !verified.rows.length ||
                    !verified.rows.every(row=>Array.isArray(row) && row.length===headings.length))throw Error('Run the cash flow report again.');
                const lines=verified.rows.map(row=>csvRow([...row.map((v,i)=>i===7 && /^-\d+(?:\.\d+)?$/.test(v)?Number(v):v),from,to,timezone]));
                await current.saveCsv(['\uFEFF',csvRow([...headings,'From UTC','To UTC','Outlet time zone']),...lines],'cash-flow');
                return lines.length;
            });
            return;
        }
        if(['open_registers','stale_registers','cash_balance','register_variance','tender_reconciliation','register_outliers','till_paid_outs'].includes(report.intent) && report.link==='#/registerreport'){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            recordLink(actions,report.link,'View register report');
            if(report.register_export && report.scope?.branch_id)downloadButton(actions,report.scope.branch_id,async current=>{
                const {branch_id,from,to,timezone,asOf}=report.scope;
                const verified=await request('reports/registers',{report_branch:branch_id,from,to,intent:report.intent,period:report.period,hours:report.scope.hours,check:report.register_export});
                if(!current())return 0;
                const view=verified?.view;
                if(verified?.check!==report.register_export || !Array.isArray(view?.rows)||!view.rows.length)throw Error('Run the register report again.');
                if(report.intent==='stale_registers'||report.intent==='open_registers'){
                    await current.saveCsv(['\uFEFF',csvRow([...view.columns,'Checked UTC','Coverage']),
                        ...view.rows.map(row=>csvRow([...row,asOf,view.note]))],'open-tills');
                    return view.rows.length;
                }
                const lines=view.rows.map(row=>csvRow([...row.map((v,i)=>i && /^-\d+(\.\d+)?$/.test(v)?Number(v):v),view.currency,asOf||from,asOf||to,timezone,view.note]));
                await current.saveCsv(['\uFEFF',csvRow([...view.columns,'Currency','From UTC','To UTC','Outlet time zone','Coverage']),...lines],'registers');
                return lines.length;
            });
            return;
        }
        if(report.ranking_export && report.scope?.branch_id){
            const actions=reportControls(report).addClass('assist-ranking-download');
            if(['#/itemReport','#/categoryReport','#/paymentReport'].includes(report.link))recordLink(actions,report.link,i18n.t('lang_view_report','View report'));
            downloadButton(actions,report.scope.branch_id,async current=>{
                const {check,count,digest}=report.ranking_export;
                const {branch_id,from,to}=report.scope;
                const result=await request('reports/product-ranking',{intent:report.intent,report_branch:branch_id,from,to,check,category:report.ranking_category,product:report.ranking_product});
                if(!current())return 0;
                const bytes=new TextEncoder().encode(JSON.stringify([result.columns,result.rows]));
                const hash=await window.crypto.subtle.digest('SHA-256',bytes);
                if(result.check!==check || result.rows.length!==count ||
                    Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')!==digest)
                    throw Error('Report figures changed. Run the report again.');
                if(!current())return 0;
                const amounts=['payment_mix','category_performance'].includes(report.intent)?new Set([2]):undefined;
                await current.saveCsv(['\uFEFF',csvRow(result.columns),...result.rows.map(row=>csvRow(row,amounts))],report.intent);
                return count;
            });
            if(report.intent==='payment_mix'){
                downloadButton(actions,report.scope.branch_id,current=>exportReport(report,current),'Receipt details CSV');
                actions.children('[role=status]').appendTo(actions);
            }
            return;
        }
        if(['profit','gross_profit','financial_summary'].includes(report.intent) && report.link==='#/dashboard'){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            recordLink(actions,report.link,i18n.t('lang_open_dashboard','Open dashboard'));
            const summary=report.earnings_export;
            if(summary && report.scope?.branch_id)downloadButton(actions,report.scope.branch_id,async current=>{
                const {branch_id,from,to,timezone}=report.scope;
                const verified=await request('reports/earnings',{report_branch:branch_id,from,to,gross:summary.gross,check:summary.check});
                if(!current())return 0;
                const headings=['Currency','Bills','Returns already deducted','Sales tax excluded','Sales before tax','Cost of goods sold','Gross profit'];
                if(summary.damage)headings.push('Damaged returns');
                if(!summary.gross)headings.push('Cash Book debits','Net profit');
                await verifyEarnings(report,verified);
                if(!current())return 0;
                const signed=new Set([6,headings.length-1]);
                const lines=verified.rows.map(row=>csvRow([...row,from,to,timezone],signed));
                await current.saveCsv(['\uFEFF',csvRow([...headings,'From UTC','To UTC','Outlet time zone']),...lines],'earnings');
                return lines.length;
            });
            return;
        }
        if(report.intent==='purchase_line' && !report.supplier_picker && !report.purchase_picker && !report.purchase_review && report.link==='#/receivings/new'){
            recordLink($('<div class="assist-record-actions">').appendTo(feed),report.link,i18n.t('lang_new_purchase','New Purchase'));
            return;
        }
        if(['margin_review','stock_valuation','out_of_stock','negative_stock','stock_quantity','zero_stock','missing_selling_prices','below_purchase_cost','missing_purchase_costs','missing_product_images','incomplete_catalog','catalog_name_review','duplicate_products'].includes(report.intent) && report.link==='#/items'){
            const actions=reportControls(report);
            recordLink(actions,report.link,i18n.t('lang_items','Items'));
            if(saved && nameReports.has(report.intent)){
                // CSV fetches current rows. Never label those as the saved snapshot.
                const generation=scopeRevision;
                const text=report.intent==='duplicate_products'?'Show duplicate products':'Review product names';
                $('<button type="button" class="assist-inline-action">').text(i18n.t('lang_refresh_product_review', 'Refresh product review')).appendTo(actions).on('click',function(){
                    if(generation!==scopeRevision || !validNameReport(report) || !this.isConnected){
                        actions.empty().text(i18n.t('lang_the_outlet_changed_run_this_review_again', 'The outlet changed. Run this review again.'));
                        return;
                    }
                    if(!sending && !queue.some(task=>task.text===text)){
                        enqueue({text});
                        renderQueue();
                        drain();
                    }
                });
                return;
            }
            if(report.catalog_branch && report.presentation?.rows?.length)
                downloadButton(actions,report.catalog_branch,current=>exportCatalog(report,current));
            return;
        }
        if(report.intent==='current_inventory' && report.link==='#/items'){
            recordLink(reportControls(report),'#/items',i18n.t('lang_items','Items'));
            return;
        }
        if(report.intent==='employee_list' && report.link==='#/users'){
            recordLink(reportControls(report).addClass('assist-employee-directory'),'#/users',i18n.t('lang_user_title','Employees'));
            return;
        }
        if(['business_review','business_health'].includes(report.intent) && report.scope){
            const views=(report.presentations||[]).filter(v=>v.currency && v.rows?.length);
            const actions=reportControls(report);
            recordLink(actions,'#/dashboard',i18n.t('lang_view_report','View report'));
            if(report.intent==='business_health'){
                if(report.complete===true && report.health_export)downloadButton(actions,report.scope.branch_id,async current=>{
                    const verified=await request('reports/business-health',{report_branch:report.scope.branch_id,
                        period:report.period,at:report.health_export.at,check:report.health_export.check});
                    if(!current())return 0;
                    if(verified?.check!==report.health_export.check || !sameHealthTables(report.presentations,verified.tables) ||
                        !Number.isFinite(Date.parse(verified.checkedAt)))throw Error('Run the health report again.');
                    const lines=[];
                    for(const view of verified.tables){
                        const comparison=view.layout==='performanceReview';
                        const accounts=view.columns[1]==='Currency';
                        const period=comparison?view.note:verified.checkedAt;
                        const context=comparison?view.warning:view.note;
                        if(!view.rows.length)lines.push(csvRow([view.title,period,'','No open balances','','','','',context]));
                        for(const row of view.rows){
                            if(comparison){
                                const change=/^[+-]?\d+(?:\.\d+)?$/.test(row[3])?Number(row[3]):row[3];
                                lines.push(csvRow([view.title,period,view.currency,row[0],'',row[1],row[2],change,context]));
                            }else if(accounts){
                                for(let i=2;i<row.length;i++)
                                    lines.push(csvRow([view.title,period,row[1],view.columns[i],row[0],'',row[i],'',context]));
                            }else lines.push(csvRow([view.title,period,'',row[0],'','',row[1],'',context]));
                        }
                    }
                    if(lines.length)await current.saveCsv(['\uFEFF',csvRow(['Section','Period or verification time','Currency','Measure','Age','Previous','Current','Change','Coverage']),...lines],'business_health');
                    return lines.length;
                });
                return;
            }
            if(views.length && report.complete===true)
                downloadButton(actions,report.scope.branch_id,async current=>{
                    if(!await canExportSnapshot(report,current))return 0;
                    const numeric=v=>typeof v==='string' && /^[+-]?\d+(?:\.\d+)?$/.test(v)?Number(v):v;
                    const lines=views.flatMap(v=>v.rows.map(([label,...values])=>
                        csvRow([v.currency,label,...values.map(numeric),v.note,v.warning||''])));
                    await current.saveCsv(['\uFEFF',csvRow(['Currency','Measure','Previous','Current','Change','Periods','Coverage']),...lines],'business_review');
                    return lines.length;
                });
            return;
        }
        if(report.explain_profit && report.scope){
            const tables=(report.presentations||[]).filter(v=>v.layout==='profitReconciliation' && v.rows?.length);
            const actions=reportControls(report);
            recordLink(actions,'#/dashboard',i18n.t('lang_view_report','View report'));
            if(tables.length && !/unavailable/i.test(report.answer)){
                downloadButton(actions,report.scope.branch_id,async current=>{
                    if(!await canExportSnapshot(report,current))return 0;
                    const {previous_from,previous_to,from,to}=report.scope;
                    const lines=tables.flatMap(v=>v.rows.map(row=>csvRow([v.currency,...row,previous_from,previous_to,from,to])));
                    await current.saveCsv(['\uFEFF',csvRow(['Currency','Component','Previous','Current','Impact',
                        'Previous start UTC','Previous end UTC','Current start UTC','Current end UTC']),...lines],'profit_change');
                    return lines.length;
                });
            }
            return;
        }
        if(report.intent==='quote_funnel' && report.scope){
            const actions=reportControls(report);
            recordLink(actions,'#/quotes',i18n.t('lang_open_quotations','Open Quotations'));
            if(report.presentation?.rows?.length){
                downloadButton(actions,report.scope.branch_id,async current=>{
                    if(!await canExportSnapshot(report,current))return 0;
                    const {columns,rows}=report.presentation;
                    await current.saveCsv(['\uFEFF',csvRow(columns),...rows.map(row=>csvRow(row))],'quote_conversion');
                    return rows.length;
                });
            }
            return;
        }
        if(['stock_movements','stock_ageing'].includes(report.intent) && report.scope){
            const ageing=report.intent==='stock_ageing';
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            recordLink(actions,'#/stocklogs','View stock logs');
            if((ageing || report.stock_direction==='outliers' || report.ledger_export) && report.presentation?.rows?.length){
                downloadButton(actions,report.scope.branch_id,async current=>{
                    if(!current())return 0;
                    const revision=displayedAccess,branch=report.scope.branch_id;
                    const {employee_ids,employee_revision}=report;
                    if(!ageing && report.presentation.columns.includes('Changed by') && (!employee_ids?.length || !employee_revision))
                        throw Error('Run the stock report again with your current access.');
                    const checked=ageing
                        ? await request('access?check=stock-ageing&branch='+encodeURIComponent(branch))
                        : await request('reports/stock-movements/verify',{report_branch:branch,employee_ids,employee_revision,ledger_export:report.ledger_export});
                    if(!current())return 0;
                    if(!revision || revision!==displayedAccess || checked?.accessRevision!==revision || checked.branch_id!==branch)
                        throw Error('Access could not be verified. Run the report again.');
                    if(report.ledger_export){
                        const {count,check,digest}=report.ledger_export;
                        const bytes=new TextEncoder().encode(JSON.stringify([checked.columns,checked.rows]));
                        const hash=await window.crypto.subtle.digest('SHA-256',bytes);
                        if(checked.check!==check || checked.rows?.length!==count ||
                            Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')!==digest)
                            throw Error('Stock movements changed. Run the report again.');
                        if(!current())return 0;
                        await current.saveCsv(['\uFEFF',csvRow(checked.columns),...checked.rows.map(row=>csvRow(row))],'stock_movements');
                        return count;
                    }
                    const {columns,rows,currencyDigits}=report.presentation;
                    const data=ageing ? rows.map(([age,value,n])=>[age,value.toFixed(currencyDigits),n]) : rows;
                    await current.saveCsv(['\uFEFF',csvRow(columns),...data.map(row=>csvRow(row))],ageing?'stock_ageing':'stock_adjustment_review');
                    return rows.length;
                });
            }
            return;
        }
        if(report.customer_profile && report.scope && /^[a-f0-9]{24}$/i.test(report.customer_id)) {
            const actions=$('<div class="assist-record-actions assist-profile-actions assist-sales-downloads">').appendTo(feed);
            const revision=scopeRevision;
            recordLink(actions,'#/customers/'+report.customer_id,'View customer').on('click',event=>{
                if(revision!==scopeRevision||String(PosnicPro.local.get('branch_id_set'))!==report.scope.branch_id)
                    event.preventDefault();
                else if(!event.ctrlKey&&!event.metaKey&&!event.shiftKey)setOpen(false);
            });
            if(!report.presentation?.rows?.length || !report.profile_check)return;
            downloadButton(actions,report.scope.branch_id,async current=>{
                if(!current())return 0;
                const {columns,rows,name,period}=await request('reports/customer-profile',{
                    report_branch:report.scope.branch_id,customer_id:report.customer_id,mode:report.customer_profile,
                    period:report.period,from:report.scope.from,to:report.scope.to,check:report.profile_check
                });
                if(!current())return 0;
                await current.saveCsv(['\uFEFF',csvRow(['Customer','Period',...columns]),...rows.map(row=>csvRow([name,period,...row]))],report.customer_profile==='statement'?'customer_statement':'customer_products');
                return rows.length;
            },report.customer_profile==='statement'?'Download full statement CSV':'Download product CSV');
            return;
        }
        const breakdown=breakdowns[report.intent];
        if(breakdown && report.scope){
            const views=report.presentations || [report.presentation];
            if (!views.some(view=>view?.rows?.length)) return;
            if (views.every(view=>view?.currency && view.columns.length+(report.intent==='sales_forecast'?3:0)===breakdown.fields.length)){
                const actions=reportControls(report);
                recordLink(actions,breakdown.page,breakdown.page==='#/sales'
                    ? i18n.t('lang_sales_history','Sales History') : i18n.t('lang_view_report','View report'));
                downloadButton(actions,report.scope.branch_id,async current=>{
                    if(!await canExportSnapshot(report,current))return 0;
                    const warnings=views.some(view=>view.warning);
                    const ranges=report.intent==='sales_forecast' && views.every(view=>view.projection);
                    const lines=views.flatMap(view=>{
                        const coverage=warnings?[view.warning||'']:[];
                        const history=view.rows.map(row=>csvRow([view.currency,...row.map((cell,i)=>
                            i===view.currencyColumn&&Number.isFinite(cell)&&Number.isInteger(view.currencyDigits)&&
                            view.currencyDigits>=0&&view.currencyDigits<=4 ? cell.toFixed(view.currencyDigits):cell),
                            ...(ranges?['','','','','']:[]),...coverage]));
                        // Keep projections additive per currency. Repeating the estimate on
                        // historical rows overstates the outlook when a workbook sums it.
                        if(ranges){
                            const {month,value,low,high}=view.projection;
                            history.push(csvRow([view.currency,'','','','',month,value,view.stats[1][1],low,high,...coverage]));
                        }
                        return history;
                    });
                    await current.saveCsv(['\uFEFF',csvRow(['Currency',...breakdown.fields,...(ranges?['Historical error range low','Historical error range high']:[]),...(warnings?['Coverage']:[])]),...lines],breakdown.file);
                    return lines.length;
                },report.intent==='profit_opportunities'?'Download displayed CSV':undefined);
                if(report.intent==='payment_mix')
                    downloadButton(actions,report.scope.branch_id,current=>exportReport(report,current),'Receipt details CSV');
                return;
            }
        }
        if(report.intent==='purchase_totals' && report.scope && report.link==='#/receivingreport'){
            recordLink(reportControls(report),report.link,i18n.t('lang_view_report','View report'));
            return;
        }
        // Older saved totals only carry the bill count in the answer.
        const oldEmptyTotal=report.intent==='recorded_total' && report.sales_export?.empty===undefined && / across 0 bills\./.test(report.answer||'');
        if(!report.scope || oldEmptyTotal || report.sales_export?.empty || report.sales_summary?.bills===0 || report.recent_sales?.entries?.length===0)return;
        if(!report.sales_export&&!reportTables[report.intent]){
            const pages=['#/registerreport','#/expiryreport','#/receivings','#/taxpayable','#/taxreport','#/paymentreport','#/itemreport','#/categoryreport','#/lowstockitems','#/lowstockitems/filter/below','#/lowstockitems/filter/at','#/lowstockitems/filter/positive'];
            const page=String(report.link||'').toLowerCase();
            const expiryPage = report.intent === 'expiry_report' && /^#\/expiryreport\/range\/(?:any|\d{4}-\d{2}-\d{2})\/\d{4}-\d{2}-\d{2}$/.test(page);
            if(pages.includes(page) || expiryPage)recordLink(reportControls(report),page,i18n.t('lang_view_report','View report'));
            return;
        }
        const actions=$('<div class="assist-record-actions">').appendTo(feed);
        const day=report.sales_summary?.day || report.recent_sales?.day;
        actions.addClass('assist-sales-downloads').attr({role:'group','aria-label':i18n.t('lang_sales_report','Sales report')});
        const status=$('<small role="status" aria-atomic="true">').appendTo(actions);
        if(day && /^\d{4}-\d{2}-\d{2}$/.test(day)){
            const pdf=$('<button type="button">').text(i18n.t('lang_day_end_pdf','Day-End PDF')).appendTo(actions);
            pdf.addClass('assist-day-pdf').prepend('<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>');
            pdf.on('click',async()=>{
                const generation=scopeRevision;
                const current=()=>generation===scopeRevision && currentChatSession() && pdf[0].isConnected && String(PosnicPro.local.get('branch_id_set'))===report.scope.branch_id;
                if(!current()){status.text(i18n.t('lang_switch_to_the_report_outlet_to_download_it','Switch to the report outlet to download it.'));return;}
                if(actions.attr('aria-busy')==='true')return;
                setDownloadBusy(actions,true);
                status.removeAttr('data-error').text(i18n.t('lang_preparing_pdf','Preparing PDF…'));
                try{
                    const blob=await new Promise((resolve,reject)=>PosnicPro.get({url:'sales/dailyReportPdf',responseType:'blob',data:{branch:report.scope.branch_id,type:'Daily',starting_date:day,ending_date:day}},resolve,reject));
                    if(!current())return;
                    if(!blob || blob.type!=='application/pdf' || await blob.slice(0,5).text()!=='%PDF-')throw Error();
                    if(!current())return;
                    PosnicPro.reportExport._download(blob,'day-end-'+day+'.pdf');
                    status.text(i18n.t('lang_pdf_downloaded','PDF downloaded.'));
                }catch(error){if(current())status.attr('data-error','true').text(error?.status===409?i18n.t('lang_day_pdf_currency_conflict','Receipts have different currencies or decimal places. Download the full CSV to review them.'):error?.status===403?i18n.t('lang_report_access_is_required','Report access is required.'):i18n.t('lang_day_end_pdf_failed','Could not download the Day-End PDF. Please try again.'));}
                finally{
                    setDownloadBusy(actions,false);
                    if(current() && pdf[0]===document.activeElement)
                        actions[0].scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
                }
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
        downloadButton(actions,report.scope.branch_id,current=>exportReport(report,current),undefined,status);
    }
    function setDownloadBusy(actions,busy){
        actions.attr('aria-busy',busy?'true':null).children('button').attr('aria-disabled',busy?'true':null);
    }
    function downloadButton(actions,branch,download,label,sharedStatus){
        const button=$('<button type="button">').text(label || i18n.t('lang_download_full_csv','Download full CSV')).appendTo(actions);
        const status=sharedStatus || $('<small role="status">').appendTo(actions);
        button.on('click',async()=>{
            // Native disabled drops keyboard focus to the document during the request.
            if(actions.attr('aria-busy')==='true' || button.attr('aria-disabled')==='true')return;
            const generation=scopeRevision;
            const current=()=>generation===scopeRevision&&currentChatSession()&&button[0].isConnected&&String(PosnicPro.local.get('branch_id_set'))===branch;
            if(!current()){status.text(i18n.t('lang_switch_to_the_report_outlet_to_download_it', 'Switch to the report outlet to download it.'));return;}
            if(sharedStatus)setDownloadBusy(actions,true);
            else button.attr({'aria-disabled':'true','aria-busy':'true'});
            // Bind progress to this button. Two different reports may have
            // open save dialogs, and a dismissed report must stay dismissed.
            current.saveCsv=(parts,name)=>{
                if(!current())throw Error('The session or outlet changed. Run the report again.');
                if(window.electronAPI?.watchCsv)status.text('CSV · '+i18n.t('lang_saving','Saving ...'));
                return saveCsv(parts,name);
            };
            status.removeAttr('data-error').text('Preparing report…');
            try{
                const count=await download(current);
                if(current())status.text(count?(window.electronAPI?.watchCsv?'CSV saved.':'CSV download started.'):i18n.t('lang_no_records_to_export','No records to export'));
            }catch(error){
                if(current()){
                    if(withdrawReport(downloadViews.get(actions[0]),error))return;
                    if(!error.cancelled)status.attr('data-error','true');
                    status.text(error.message);
                    status[0].scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
                }
            }finally{
                if(!current() && button[0].isConnected)
                    status.attr('data-error','true').text(i18n.t('lang_the_session_or_outlet_changed_run_the_repo', 'The session or outlet changed. Run the report again.'));
                if(sharedStatus)setDownloadBusy(actions,false);
                else button.removeAttr('aria-disabled aria-busy');
                if(current() && button[0]===document.activeElement && sharedStatus)
                    actions[0].scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
            }
        });
    }
    function invoicePageValid(reply){
        const report=reply.invoice_list;
        if(!report || reply.intent!=='cancelled_invoices' ||
            !reply.scope?.branch_id || reply.scope.branch_id!==String(PosnicPro.local.get('branch_id_set')))return false;
        const {total,page,pages,entries,previous,next}=report;
        if(!Number.isSafeInteger(total) || total<0 || !Number.isInteger(page) || page<1 || page>999999 ||
            pages!==Math.max(1,Math.ceil(total/10)) || !Array.isArray(entries) ||
            entries.length!==Math.min(10,Math.max(0,total-10*(page-1))))return false;
        // Older saved replies carry the date window only in the heading.
        const period=report.window ?? String(reply.answer).split(' · ')[1] ?? '';
        if(typeof period!=='string' || (period && !/^(today|yesterday|(?:last|this) (?:week|month|year))$/.test(period)))return false;
        const pageRequest=n=>'Show cancelled invoices'+(period?' '+period:'')+' page '+n;
        return previous===(page>1?pageRequest(Math.min(pages,page-1)):undefined) &&
            next===(page<pages?pageRequest(page+1):undefined) &&
            entries.every(row=>typeof row?.id==='string' && /^[a-f0-9]{24}$/i.test(row.id) &&
                typeof row.number==='string' && row.number.trim() &&
                ['customer','cancelled','reason'].every(key=>typeof row[key]==='string')) &&
            new Set(entries.map(row=>row.id.toLowerCase())).size===entries.length;
    }
    function cancelledInvoiceList(reply,saved=false){
        if(!invoicePageValid(reply)){
            $('<div class="assist-answer assist-invalid-invoice-list" role="alert">')
                .text(i18n.t('lang_assist_cancelled_unavailable','The cancelled invoice list could not be verified for this outlet. Run the report again.')).appendTo(feed);
            return;
        }
        const report=reply.invoice_list;
        const revision=turn,generation=scopeRevision;
        if(!report.entries.length && !report.previous){answerLine(reply);return;}
        const card=$('<section class="assist-sale-review assist-invoice-list" aria-label="Cancelled invoices" data-t-aria-label="lang_cancelled_invoices">').appendTo(feed);
        $('<strong class="assist-invoice-heading">').text(reply.answer).appendTo(card);
        const wrap=$('<div class="assist-transactions-scroll" tabindex="0" role="region" aria-label="Invoice details" data-t-aria-label="lang_invoice_details">').appendTo(card);
        const table=$('<table>').appendTo(wrap);
        const header=$('<tr>').appendTo($('<thead>').appendTo(table));
        for(const name of ['Invoice','Cancelled','Reason'])$('<th scope="col">').text(name).appendTo(header);
        const body=$('<tbody>').appendTo(table);
        for(const entry of report.entries){
            const row=$('<tr>').appendTo(body), cell=$('<td>').appendTo(row);
            $('<a>').attr('href','#/invoices/'+encodeURIComponent(entry.id)).text(entry.number).appendTo(cell);
            if(entry.customer)$('<small>').text(entry.customer).appendTo(cell);
            $('<td>').text(entry.cancelled || '—').appendTo(row);
            $('<td>').text(entry.reason || '—').appendTo(row);
        }
        if(report.pages>1 || report.previous){
            const controls=$('<div class="assist-record-actions">').appendTo(card);
            $('<span>').text('Page '+report.page+' of '+report.pages).appendTo(controls);
            if(saved)return;
            for(const [label,prompt] of [['Previous page',report.previous],['Next page',report.next]]){
                if(prompt)$('<button type="button" class="assist-inline-action">').text(label).appendTo(controls).on('click',()=>{
                    if(sending || capture || editing || queue.length || pendingCash?.awaitingResolution() ||
                        revision!==turn || generation!==scopeRevision || !card[0].isConnected ||
                        !invoicePageValid(reply))return;
                    enqueue({text:prompt,cards:[]});
                    renderQueue();drain();
                });
            }
        }
        return card[0];
    }
    function recentSales(report,scope){
        if(!report.entries.length){line(report.heading);return;}
        const card=$('<section class="assist-sale-review">').appendTo(feed);
        $('<strong>').text(report.heading).appendTo(card);
        if(report.printed && report.printNote) $('<small>').css({display:'block',marginTop:'4px'}).text(report.printNote).appendTo(card);
        const wrap=$('<div class="assist-transactions-scroll">').appendTo(card);
        const invoiceRows=report.periodList||report.outstanding||report.entries.some(row=>row.invoiceNumber);
        if(invoiceRows)wrap.addClass('assist-invoice-receipts');
        const table=$('<table>').appendTo(wrap), head=$('<tr>').appendTo($('<thead>').appendTo(table));
        for(const label of [i18n.t('lang_receipt_title','Receipt'),i18n.t('lang_date_title','Date'),...(report.periodList && !report.outstanding?[i18n.t('lang_payment','Payment')]:[]),i18n.t('lang_total','Total'),...(report.outstanding?[i18n.t('lang_balance_due_2','Balance due')]:[])])$('<th scope="col">').text(label).appendTo(head);
        const body=$('<tbody>').appendTo(table);
        for(const row of report.entries){
            const tr=$('<tr>').appendTo(body),receipt=$('<td>').appendTo(tr);
            if(/^[a-f0-9]{24}$/i.test(row.id))$('<a>').attr('href','#/sales/'+row.id).text(row.receipt).appendTo(receipt);
            else receipt.text(row.receipt);
            if(row.invoiceNumber)$('<small>').text(i18n.t('lang_invoice_3','Invoice')+' '+row.invoiceNumber).appendTo(receipt);
            if((report.periodList || report.single) && row.customer)$('<small>').text(row.customer).appendTo(receipt);
            if(scope?.tender && !report.periodList && !report.single && row.payment)
                $('<small>').text(row.payment).appendTo(receipt);
            const dateCell=$('<td>').appendTo(tr);
            for(const part of String(row.date).split(' ')){
                if(dateCell.children().length)dateCell.append(' ');
                $('<span>').text(part).appendTo(dateCell);
            }
            if(report.periodList && !report.outstanding)$('<td>').text(row.payment||'—').appendTo(tr);
            $('<td>').text(row.amount).appendTo(tr);
            if(report.outstanding)$('<td>').text(row.balance).appendTo(tr);
            if(invoiceRows)tr.children().each(function(i){
                $(this).attr('data-column',head.children().eq(i).text());
            });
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
                    const amount=Number(item.price);
                    const price=item.price!=null && String(item.price).trim() && Number.isFinite(amount) && row.currency
                        ? row.currency+' '+amount.toLocaleString('en',{useGrouping:false,minimumFractionDigits:row.currencyDigits ?? 2,maximumFractionDigits:Math.max(row.currencyDigits ?? 2,8)})
                        : item.price;
                    for(const value of [item.name,item.qty,price])$('<td>').text(value??'—').appendTo(tr);
                }
            }
            if(row.returnBreakdown){
                const summary=$('<dl class="assist-sale-adjustment">').appendTo(card);
                for(const [label,amount] of [
                    [i18n.t('lang_sale_total','Sale total'),row.returnBreakdown.original],
                    [i18n.t('lang_return_amount','Return Amount'),row.returnBreakdown.returned],
                    [i18n.t('lang_net_sales','Net Sales'),row.amount],
                ]){
                    $('<dt>').text(label).appendTo(summary);
                    $('<dd>').text(amount).appendTo(summary);
                }
            }
            saleActions(row.id,row.receipt,card);
            return;
        }
        // A filtered search can resolve to one invoice without being a latest-sale query.
        if(report.periodList){
            if(report.entries.length===1 && !report.outstanding){
                const row=report.entries[0];
                saleActions(row.id,row.receipt,card);
            }
            return;
        }
        const actions=$('<div class="assist-record-actions">').appendTo(card);
        const {latest,entries}=report;
        const project=rows=>rows.map(({id,receipt,date,amount})=>[id,receipt,date,amount]);
        if(!scope?.branch_id || !scope.timezone || !scope.to || scope.from===undefined ||
           !Number.isInteger(latest) || latest<entries.length || latest>100 ||
           new Set(entries.map(row=>row.id)).size!==entries.length ||
           entries.some(row=>!/^[a-f0-9]{24}$/i.test(row.id) ||
               ![row.receipt,row.date,row.amount].every(value=>typeof value==='string' && value.trim()))){
            $('<small role="status">').text(i18n.t('lang_run_the_sales_report_again_to_download_ver', 'Run the sales report again to download verified receipts.')).appendTo(actions);
            return;
        }
        const shown=JSON.stringify(project(entries));
        const {branch_id:branch,from,to,tender,timezone}=scope;
        downloadButton(actions,branch,async current=>{
            const fresh=await request('reports/sales',{report_branch:branch,from,to,tender,latest});
            if(!current())return 0;
            if(fresh?.scope?.branch_id!==branch || fresh.scope.from!==from || fresh.scope.to!==to ||
               fresh.scope.timezone!==timezone || fresh.scope.tender!==tender || !Array.isArray(fresh.rows) ||
               fresh.rows.some(row=>!row) || JSON.stringify(project(fresh.rows))!==shown)
                throw Error('The receipts or report scope changed. Run the sales report again.');
            await current.saveCsv(['\uFEFF',csvRow(['Receipt','Date (outlet time)','Total']),...fresh.rows.map(row=>csvRow([row.receipt,row.date,row.amount]))],'recent-sales-'+fresh.rows[0].date.slice(0,10));
            return fresh.rows.length;
        },i18n.t('lang_download_csv','Download CSV'));
    }
    function salesSummary(summary){
        const labels=summary.labels||{};
        const card=$('<section class="assist-report-summary">').appendTo(feed);
        $('<small>').text(summary.period==='all time'?i18n.t('lang_all_time','All Time'):summary.day?(summary.period==='today'?labels.day||i18n.t('lang_today_so_far','Today so far'):summary.period)+' · '+summary.day:summary.period).appendTo(card);
        if(summary.outlet)$('<span>').text(summary.outlet).appendTo(card);
        $('<div>').text(labels.total||i18n.t('lang_total_sales','Total sales')).appendTo(card);
        $('<strong>').text(summary.amount).appendTo(card);
        if(summary.day){
            const metrics=$('<dl class="assist-day-metrics">').appendTo(card);
            for(const [label,value] of [[labels.bills||i18n.t('lang_bills','Bills'),summary.bills],[labels.average||i18n.t('lang_average_bill','Average bill'),summary.average],[labels.highest||i18n.t('lang_highest_bill','Highest bill'),summary.highest]]){
                const cell=$('<div>').appendTo(metrics);
                $('<dt>').text(label).appendTo(cell);
                $('<dd>').text(value??'—').appendTo(cell);
            }
            return;
        }
        $('<footer>').text(i18n.t('lang_bills','Bills')+' · '+summary.bills).appendTo(card);
    }
    const paymentLabel=method=>method==='Upi'?'UPI':method;
    function recordedLabel(bill){
        if(bill?.payment_method)return paymentLabel(bill.payment_method)+' sale recorded.';
        if(bill?.credit)return 'Credit sale recorded.';
        return bill?.allocation?'Sale recorded.':i18n.t('lang_cash_sale_recorded','Cash sale recorded.');
    }
    function showCashTender(host,record,bill){
        if(!Number.isFinite(record.cash_received)||!Number.isFinite(record.change_due))return;
        const totals=$('<div class="assist-receipt-totals">').appendTo(host);
        for(const [label,value] of [[i18n.t('lang_cash_received','Cash received'),record.cash_received],
            [i18n.t('lang_change_due','Change due'),record.change_due]]){
            $('<span>').text(label).appendTo(totals);
            $('<span>').text(bill.currency+' '+value.toFixed(bill.currencyDigits ?? 2)).appendTo(totals);
        }
    }
    function completedReceipt(card,saved,bill,message){
        card.children('.assist-price-update').remove();
        card.addClass('assist-completed');
        card.children('strong').first().text(i18n.t('lang_sales_receipt_2','Sales Receipt'));
        showCashTender(card,saved,bill || {currency:''});
        return $('<div class="assist-sale-saved" role="status" tabindex="-1">')
            .text(message || recordedLabel(bill)+' Receipt '+saved.sale_number+'.').appendTo(card);
    }
    function reconcileReceiptAmounts(bill,digits){
        const factor=10**digits;
        const minor=value=>{
            if(!Number.isFinite(value))return null;
            const scaled=value*factor,rounded=Math.round(scaled);
            return Number.isSafeInteger(rounded)&&Math.abs(scaled-rounded)<1e-6 ? rounded : null;
        };
        const versioned=bill.pricing_version!==undefined;
        if(versioned && bill.pricing_version!==1)return false;
        const adjustment=minor(versioned?bill.line_adjustment:0);
        const rounding=minor(versioned?bill.rounding:0);
        const payable=minor(bill.total),tax=minor(bill.tax);
        if([adjustment,rounding,payable,tax].includes(null)||payable<0||tax<0||
            Math.abs(adjustment)>Math.floor(bill.lines.length/2)||Math.abs(rounding)>factor/2)return false;
        let lineSum=0,taxSum=0;
        for(const item of bill.lines){
            if(!item || !Number.isFinite(item.qty) || item.qty<=0)return false;
            const total=minor(item.line_total),lineTax=minor(item.line_tax);
            if(total===null||lineTax===null||lineTax<0||lineTax>total||!Number.isFinite(item.unit_price)||item.unit_price<0)return false;
            lineSum+=total;
            taxSum+=lineTax;
            if(!Number.isSafeInteger(lineSum))return false;
        }
        const subtotal=lineSum+adjustment;
        if(!Number.isSafeInteger(subtotal)||subtotal<0||Math.abs(taxSum-tax)>Math.floor(bill.lines.length/2))return false;
        const discount=minor(bill.discount_value??0);
        if(discount===null||discount<0||discount>subtotal)return false;
        if(bill.discount_percent){
            if(!Number.isFinite(bill.discount_percent)||bill.discount_percent<=0||bill.discount_percent>100||
                minor(bill.subtotal)!==subtotal||bill.discount_value==null||
                Math.abs(subtotal*(bill.discount_percent/100)-discount)>1.000001)return false;
        }else if(discount || (bill.subtotal!==undefined && minor(bill.subtotal)!==subtotal))return false;
        const due=subtotal-discount;
        return due+rounding===payable && (!rounding || Math.round(due/factor)*factor===payable);
    }
    // Compare adjacent server previews only. Never infer a change from a
    // transcript, a different review, or an unverified local edit.
    function draftChanges(card,result,bill,previous,money){
        if(!previous || !result.cash_review || result.cash_review!==previous.id ||
            result.revision!==previous.version+1 || bill.currency!==previous.bill.currency ||
            (bill.currencyDigits??2)!==(previous.bill.currencyDigits??2))return;
        const index=lines=>new Map(lines.map(line=>[line.item_id,line]));
        const before=index(previous.bill.lines),after=index(bill.lines);
        if(before.size!==previous.bill.lines.length || after.size!==bill.lines.length)return;
        const changes=[];
        const add=(label,from,to)=>{if(from!==to)changes.push([label,from,to]);};
        for(const id of new Set([...before.keys(),...after.keys()])){
            if(!id)return;
            const old=before.get(id),next=after.get(id);
            const name=(next||old).item_name;
            add(name,Number(old?.qty||0),Number(next?.qty||0));
            if(old && next)add(name+' · '+i18n.t('lang_unit_price','Unit price'),money(old.unit_price),money(next.unit_price));
        }
        add(i18n.t('lang_discount_title','Discount'),(previous.bill.discount_percent||0)+'%',(bill.discount_percent||0)+'%');
        if(previous.bill.allocation && bill.allocation){
            const paid=new Map(Object.entries(previous.bill.allocation));
            const revised=new Map(Object.entries(bill.allocation));
            for(const method of new Set([...paid.keys(),...revised.keys()])){
                add(paymentLabel(method),money(paid.get(method)??0),money(revised.get(method)??0));
            }
        }
        add(i18n.t('lang_total','Total'),money(previous.bill.total),money(bill.total));
        if(!changes.length)return;
        const panel=$('<div class="assist-draft-changes" role="group">')
            .attr('aria-label',i18n.t('lang_review_changes','Review changes')).appendTo(card);
        const grid=$('<dl>').appendTo(panel);
        for(const [label,from,to] of changes){
            $('<dt>').text(label).appendTo(grid);
            const values=$('<dd dir="ltr">').appendTo(grid);
            $('<span class="assist-spoken-label">').text(i18n.t('lang_before','Before')+' ').appendTo(values);
            $('<span>').text(from).appendTo(values);
            $('<span aria-hidden="true">').text(' → ').appendTo(values);
            $('<span class="assist-spoken-label">').text(', '+i18n.t('lang_after','After')+' ').appendTo(values);
            $('<b>').text(to).appendTo(values);
        }
    }
    function receiptReview(host,result,question=true,previous=pendingCash?.preview){
        const bill=result.receipt_summary;
        const amount = value => (typeof value === 'number' || typeof value === 'string' && value.trim() !== '') && Number.isFinite(Number(value));
        const digits = bill?.currencyDigits ?? 2;
        if (!Array.isArray(bill?.lines) || !bill.lines.length || !Number.isInteger(digits) || digits < 0 || digits > 4 ||
            !amount(bill.total) || !amount(bill.tax) || !consistentAllocation(bill,digits) ||
            !bill.lines.every(item => typeof item?.item_name === 'string' && amount(item.qty) && Number(item.qty) > 0 && amount(item.unit_price))) {
            $('<div class="assist-answer">').text(i18n.t('lang_assist_receipt_incomplete','The receipt details are incomplete. Reopen the sale to review the items and total.')).appendTo(host);
            return;
        }
        const showAmounts=reconcileReceiptAmounts(bill,digits);
        if(bill.pricing_version!==undefined && !showAmounts){
            $('<div class="assist-answer assist-unit-warning" role="alert">')
                .text('The receipt amounts could not be verified. Reopen the sale to check the items, discounts and rounding.')
                .appendTo(host);
            return;
        }
        const card=$('<section class="assist-sale-review">').data('bill',bill).data('review',result.cash_review).data('version',result.revision||0).appendTo(host);
        const cancelled=result.checkout_status==='cancelled' || result.answer==='Checkout cancelled.';
        const archived=!question && !cancelled && !result.parked_sale && !result.sale_number;
        const heading=archived ? (result.checkout_status==='superseded'?'Earlier checkout review':'Checkout review') :
            cancelled ? (bill.review_language && result.answer || i18n.t('lang_checkout_cancelled','Checkout cancelled.')) :
            question ? i18n.t('lang_new_sale','New sale') : i18n.t('lang_sales_receipt_2','Sales Receipt');
        $('<strong>').text(heading).appendTo(card);
        if(question && !cancelled){
            $('<span class="assist-draft-badge">').text(i18n.t('lang_draft','Draft')).prependTo(card);
        }
        if(archived){
            const notice=result.checkout_status==='superseded'?'See the later review in this conversation.' :
                bill.split_draft?'The payment split was incomplete at this revision.' :
                'No matching receipt verified. Check Sales History before starting another sale.';
            $('<small class="assist-checkout-notice">').text(notice).appendTo(card);
            if(result.checkout_status!=='superseded')recordLink($('<div class="assist-record-actions">').appendTo(card),'#/sales','Sales History');
        }
        $('<small>').text(bill.customer).appendTo(card);
        if(bill.bundle_offer && bill.bundle_name && Number.isSafeInteger(bill.bundle_count)){
            $('<div class="assist-bundle-label">').text(bill.bundle_count+' × '+bill.bundle_name).appendTo(card);
        }
        const table=$('<table>').toggleClass('assist-priced-lines',showAmounts).appendTo(card);
        const head=$('<tr>').appendTo($('<thead>').appendTo(table));
        const headingAmount=showAmounts?i18n.t('lang_line_total','Line total'):i18n.t('lang_unit_price','Unit price');
        for(const label of [i18n.t('lang_item','Item'),i18n.t('lang_quantity_title','Qty'),headingAmount]){
            $('<th scope="col">').text(label).appendTo(head);
        }
        const money=value=>bill.currency+' '+Number(value).toFixed(bill.currencyDigits ?? 2);
        if(question && !cancelled){
            draftChanges(card,result,bill,previous,money);
            card.children('.assist-draft-changes').insertBefore(table);
        }
        const rows=$('<tbody>').appendTo(table);
        for(const item of bill.lines){
            const row=$('<tr>').appendTo(rows);
            const name=$('<td>').text(item.item_name).appendTo(row);
            if(typeof item.unit==='string' && item.unit)$('<small class="assist-selling-unit">').text(item.unit).appendTo(name);
            if(item.customer_price===true)$('<small class="assist-customer-price">').text(i18n.t('lang_customer_price','Customer price')).appendTo(name);
            if(item.discount_amount||item.discount_percentage)$('<small>').text(item.discount_amount?
                i18n.t('lang_discount_amount','Discount amount')+' '+money(item.discount_amount):
                i18n.t('lang_discount_title','Discount')+' '+item.discount_percentage+'%').appendTo(name);
            $('<td>').text(item.qty).appendTo(row);
            const price=$('<td>').appendTo(row);
            if(showAmounts){
                $('<b>').text(money(item.line_total)).appendTo(price);
                $('<small>').text(money(item.unit_price)+' '+i18n.t('lang_each','each')).appendTo(price);
            }else price.text(money(item.unit_price));
        }
        const totals=$('<div class="assist-receipt-totals">').appendTo(card);
        const adjustment=(label,value)=>{
            if(!showAmounts || bill.pricing_version!==1 || !value)return;
            $('<span>').text(label).appendTo(totals);
            $('<span>').text((value<0?'−':'+')+money(Math.abs(value))).appendTo(totals);
        };
        adjustment('Line rounding',bill.line_adjustment);
        if (bill.discount_percent) {
            const full=Number.isFinite(bill.subtotal)&&Number.isFinite(bill.discount_value);
            if(full){
                $('<span>').text(i18n.t('lang_subtotal','Subtotal')).appendTo(totals);
                $('<span>').text(money(bill.subtotal)).appendTo(totals);
            }
            const label=i18n.t('lang_discount_title','Discount'),rate=bill.discount_percent+'%';
            $('<span>').text(full?label+' ('+rate+')':label).appendTo(totals);
            $('<span>').text(full?'−'+money(bill.discount_value):rate).appendTo(totals);
        }
        adjustment('Outlet rounding',bill.rounding);
        $('<span>').text(i18n.t('lang_tax','Tax :')).appendTo(totals);
        $('<span>').text(money(bill.tax)).appendTo(totals);
        $('<strong>').text(bill.credit?'Amount owed':i18n.t('lang_total','Total')).appendTo(totals);
        $('<strong>').text(money(bill.total)).appendTo(totals);
        if(bill.split_draft){
            const delta=splitBalance(bill,digits);
            const note=$('<div class="assist-rebalance" role="status">').appendTo(totals);
            $('<strong>').text(delta>0?'Still to allocate':'Overallocated').appendTo(note);
            $('<strong>').text(money(Math.abs(delta)/10**digits)).appendTo(note);
            $('<small>').text(Object.entries(bill.split_draft).map(([method,amount])=>
                paymentLabel(method)+' '+money(amount)).join(' · ')).appendTo(note);
        }
        for(const [method,amount] of Object.entries(bill.allocation||{})){
            $('<span>').text(method==='Upi'?'UPI':method).appendTo(totals);
            $('<span>').text(money(amount)).appendTo(totals);
        }
        if(bill.payment_method){
            $('<span>').text(i18n.t('lang_payment_2', 'Payment')).appendTo(totals);
            $('<span>').text(paymentLabel(bill.payment_method)).appendTo(totals);
        }
        if(question && bill.payment_question){
            $('<p class="assist-payment-question" dir="auto">').attr('lang',bill.review_language)
                .text(bill.payment_question).appendTo(host);
        }else if(question)$('<p class="assist-payment-question">').text(bill.split_draft?
            'The total changed. Update the split or choose one payment method before confirming.':bill.payment_method?
            'Verify '+money(bill.total)+' received by '+paymentLabel(bill.payment_method)+' before saving. This will not charge the customer.':bill.credit?'Record this total as owed by '+bill.customer+'?':bill.allocation?'Have you received all split payments?':i18n.t('lang_have_you_received_the_cash','Have you received the cash?')).appendTo(host);
        if(question && bill.customer && bill.lines.some(line=>line.customer_price)){
            const identity=$('<strong class="assist-priced-customer" dir="auto">')
                .text(bill.customer+' · '+money(bill.total));
            host.children('.assist-payment-question').last().prepend(identity);
        }
        return card;
    }
    function viewSavedRecord(payload,recordHost=feed){
        if(payload.catalog_kind==='category' && /^[a-f\d]{24}$/i.test(payload.categoryId)){
            const actions=$('<div class="assist-record-actions">').appendTo(recordHost);
            recordLink(actions,'#/categories/'+payload.categoryId,'Open category').on('click',()=>setOpen(false));
        }
        if((payload.catalog_kind==='categorise' && (payload.outcome || (!payload.proposal && payload.presentation))) || (payload.catalog_kind==='barcodes' && payload.outcome) || (['category_prices','margin_prices','cost_prices'].includes(payload.catalog_kind) && (payload.outcome?.skipped?.length || payload.outcome?.restored || payload.outcome?.historyMissing?.length))){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            recordLink(actions,'#/items','Review items').on('click',()=>setOpen(false));
        }
        if(payload.intent==='catalog_saved' && ['archive','restore'].includes(payload.catalog_kind)){
            const actions=$('<div class="assist-record-actions">').appendTo(recordHost);
            const open=window.PosnicPro?.items?.availability;
            if(typeof open==='function'){
                $('<button type="button" class="assist-inline-action">').text(i18n.t('lang_product_availability', 'Product availability'))
                    .appendTo(actions).on('click',()=>{setOpen(false);open(payload.productSearch);});
            }else{
                const exact=/^[a-f\d]{24}$/i.test(payload.itemId);
                recordLink(actions,exact?'#/items/'+payload.itemId:'#/items',exact?'Open item':'Open Items').on('click',()=>setOpen(false));
            }
            return;
        }
        if(payload.intent==='refund_print' && /^[a-f\d]{24}$/i.test(payload.refund_print_id)){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            recordLink(actions,'#/sales/'+payload.refund_print_id+'/returnprint',i18n.t('lang_print_refund_receipt','Print refund receipt'))
                .on('click',event=>{if(!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey)setOpen(false);});
        }
        if(['sale_editor','sale_return'].includes(payload.intent) && /^[a-f\d]{24}$/i.test(payload.receipt_context)){
            const actions=$('<div class="assist-record-actions">').appendTo(feed);
            const returning=payload.intent==='sale_return';
            if(returning){
                const endpoint='receipts/'+payload.receipt_context+'/refund-preview';
                const details=$('<div class="assist-refund-review" hidden>').insertAfter(actions);
                const title=$('<strong class="assist-refund-title">').appendTo(details);
                const status=$('<p role="status" tabindex="-1">').attr('id','assist-refund-'+(++refundStatusIndex)).appendTo(details);
                const receipts=$('<div class="assist-record-actions assist-refund-receipts" hidden>').appendTo(details);
                const splitNote=$('<p hidden>').attr('id',status[0].id+'-split').insertBefore(receipts);
                let form, confirm;
                function focusReview(target=status){
                    if(!active() || !details.is(':visible'))return;
                    const current=document.activeElement;
                    if(current!==document.body && current!==preview[0] && !details[0].contains(current))return;
                    target[0].focus({preventScroll:true});
                    const area=feed[0].getBoundingClientRect(), rect=target[0].getBoundingClientRect();
                    if(rect.top<area.top+6 || rect.bottom>area.bottom-6)
                        feed[0].scrollTop+=rect.top-area.top-Math.max(6,(area.height-rect.height)/2);
                }
                const generation=scopeRevision, outlet=PosnicPro.local.get('branch_id_set');
                let retired=false;
                const active=()=>!retired && generation===scopeRevision && details[0].isConnected &&
                    outlet===PosnicPro.local.get('branch_id_set');
                function offerConfirmation(quote,unlock){
                    confirm?.remove();confirm=null;
                    if(!active() || !quote.review_id || access.mode==='read')return;
                    const amount=quote.currency+' '+Number(quote.return_amount).toFixed(quote.currencyDigits ?? 2);
                    const receipt='receipts/'+payload.receipt_context+'/refund-';
                    const review={review_id:quote.review_id};
                    let checking=false,submitted=false;
                    const button=confirm=$('<button type="button" class="assist-inline-action">')
                        .text('Record refund · '+amount).insertBefore(receipts);
                    if(quote.split_payment===true){
                        splitNote.text(i18n.t('lang_split_payment', 'Split payment')+' · '+i18n.t('lang_assist_return_funds', 'Recording a return does not transfer funds. Verify repayment separately.')).prop('hidden',false).insertBefore(button);
                        button.attr('aria-describedby',splitNote[0].id);
                    }else splitNote.prop('hidden',true);
                    const recovery={check,focus:()=>{
                        details[0].scrollIntoView({block:'center'});
                        (button.prop('disabled')?status.attr('tabindex','-1'):button)[0].focus({preventScroll:true});
                    }};
                    function release(){
                        if(pendingRefund===recovery)pendingRefund=null;
                    }
                    function recorded(result){
                        if(!active() || !result || !/^[a-f\d]{24}$/i.test(result.sale_id) ||
                            typeof result.return_id!=='string' || !result.return_id.trim() ||
                            !Number.isFinite(result.return_amount) || result.return_amount!==quote.return_amount)return false;
                        release();
                        form?.remove();button.remove();
                        returnTables.get(payload)?.remove();
                        returnTables.delete(payload);
                        status.text('Refund recorded · '+amount+
                            (quote.stock_effects?.some(e=>e.damaged)?' · Damaged units kept out of stock.':''));
                        const link=recordLink(receipts.prop('hidden',false),'#/sales/'+result.sale_id+'/returnprint','')
                            .on('click',event=>{
                                if(!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey)setOpen(false);
                            });
                        $('<span>').text(i18n.t('lang_print_refund_receipt','Print refund receipt')).appendTo(link);
                        $('<b>').text(amount).appendTo(link);
                        $('<small dir="ltr">').text(result.return_id).appendTo(link);
                        if(quote.items.some((line,i)=>line.quantity!==quote.available[i]?.quantity) || quote.items.length!==quote.available.length){
                            draft=quote.damage_requested?{selection:[],damage:true}:undefined;
                            preview.prop('hidden',false).text(i18n.t('lang_preview_remaining_refund', 'Preview remaining refund')).prop('disabled',false);
                            saleLink.prop('hidden',!!quote.damage_requested);
                        }else preview.remove();
                        focusReview();
                        return true;
                    }
                    function unknown(message){
                        status.text(message+' Check '+amount+' before returning any money.');
                        button.text(i18n.t('lang_check_refund_status', 'Check refund status')).prop('disabled',false);
                    }
                    async function check(){
                        if(!active() || checking || pendingRefund!==recovery)return;
                        checking=true;
                        button.prop('disabled',true);
                        status.text('Checking refund status…');
                        try{
                            const data=await request(receipt+'status',review);
                            if(!active())return;
                            const summary=data?.summary;
                            if(!summary || summary.receipt!==quote.receipt || summary.currency!==quote.currency ||
                                summary.return_amount!==quote.return_amount || summary.currencyDigits!==quote.currencyDigits){
                                unknown('The refund details could not be verified.');
                            }else if(data.state==='ready'){
                                submitted=false;
                                release();
                                unlock();
                                status.text('No refund recorded for this review. Confirm to refund '+amount+'.');
                                button.text('Confirm refund · '+amount).prop('disabled',false);
                            }else if(data.state!=='recorded' || !recorded(data.result)){
                                unknown(data.state==='processing'?'The refund is still processing.':'Refund not verified.');
                            }
                        }catch(error){
                            if(!active())return;
                            if([400,403,404,409].includes(error.status)){
                                release();
                                form?.remove();button.remove();actions.remove();
                                returnTables.get(payload)?.remove();
                                returnTables.delete(payload);
                                status.text(i18n.t('lang_refund_not_verified_check_sales_history_be', 'Refund not verified. Check Sales History before returning any money.'));
                                recordLink(receipts.prop('hidden',false),'#/sales/'+payload.receipt_context,
                                    i18n.t('lang_view_details','View details'));
                                focusReview();
                            }else unknown('Unable to verify this refund.');
                        }finally{checking=false;}
                    }
                    button.on('click',async function(){
                        if(!active() || this.disabled)return;
                        if(submitted)return check();
                        if(sending)return;
                        if(pendingRefund)return pendingRefund.focus();
                        if(!access.cloud || access.mode==='read' || changingAccess){
                            status.text(i18n.t('lang_check_your_access_before_recording_a_refun', 'Check your access before recording a refund.'));
                            return;
                        }
                        const register=window.PosnicPro?.sales?.saleRegisterId?.();
                        if('return_register_id' in review && register!==review.return_register_id){
                            status.text(i18n.t('lang_the_active_register_changed_preview_the_re', 'The active register changed. Preview the refund again.'));
                            button.remove();preview.prop('disabled',false);return;
                        }
                        review.return_register_id=register;
                        submitted=true;
                        pendingRefund=recovery;
                        saleLink.prop('hidden',true);
                        checking=true;
                        details.find('button,input,select').prop('disabled',true);preview.prop('disabled',true);
                        status.text('Recording refund…');
                        try{
                            const result=await request(receipt+'confirm',review);
                            if(recorded(result))return;
                        }catch{
                            // A failed acknowledgement is not proof that the till was unchanged.
                        }finally{checking=false;}
                        await check();
                    });
                }
                let draft=payload.refund_request;
                const preview=$('<button type="button">').text(draft
                    ? (draft.selection.length?'Preview selected refund':'Choose items to return')
                    : 'Preview full refund').appendTo(actions);
                if(payload.refund_turn)details.one('retireRefund',()=>{
                    retired=true;
                    preview.remove();
                    if(!details.prop('hidden') && !receipts.children().length){
                        details.empty().append($('<p role="status">').text(i18n.t('lang_previous_refund_review_closed_start_a_new', 'Previous refund review closed. Start a new review to continue.')));
                    }
                });
                function previewError(error){
                    splitNote.prop('hidden',true);
                    status.text(error.message);
                    if(error.status!==409)return;
                    form?.remove();confirm?.remove();
                    returnTables.get(payload)?.remove();
                    returnTables.delete(payload);
                    title.text(i18n.t('lang_review_paused', 'Review paused'));
                    status.text(i18n.t('lang_reload_the_receipt_and_select_the_items_ag', 'Reload the receipt and select the items again. No refund was submitted.'));
                    if(!/receipt changed/i.test(error.message))status.text(error.message);
                    draft={selection:[]};
                    preview.prop('hidden',true);
                    $('<button type="button" class="assist-refresh-return">').text(i18n.t('lang_reload_receipt', 'Reload receipt')).appendTo(details)
                        .one('click',function(){this.remove();preview.trigger('click');})
                        .trigger('focus');
                }
                preview.on('click',async function(event){
                    if(pendingRefund)return pendingRefund.focus();
                    this.disabled=true;
                    form?.remove();confirm?.remove();details.prop('hidden',false);
                    status.text('Loading refund preview…');
                    try{
                        const choosing=draft && !draft.selection.length;
                        const quote=await request(endpoint,{...(choosing?{choose_only:true}:draft),refund_turn:payload.refund_turn});
                        if(!active())return;
                        title.text('Return · '+quote.receipt);
                        status.text(choosing?'Choose quantities, then preview the refund.':(draft?'Selected refund: ':quote.expected_return_count?'Remaining refund: ':'Full refund: ')+quote.currency+' '+Number(quote.return_amount).toFixed(quote.currencyDigits ?? 2)+'.');
                        form=$('<form>').insertBefore(receipts);
                        function showBalance(container,line){
                            if(!Number.isFinite(line.purchased) || !Number.isFinite(line.returned))return false;
                            const ledger=$('<dl class="assist-return-balance">').appendTo(container);
                            for(const [label,value] of [['Purchased',line.purchased],['Returned',line.returned],['Available',line.quantity]]){
                                const cell=$('<div>').appendTo(ledger);
                                $('<dt>').text(label).appendTo(cell);
                                $('<dd>').text(value).appendTo(cell);
                            }
                            return true;
                        }
                        const effects=new Map((quote.stock_effects||[]).map(e=>[e.key,e]));
                        const impact=(effect)=>effect?.damaged?'Damaged · No restock':effect?.tracked?'Stock +'+effect.restock:effect?'Stock not tracked':'';
                        const fields=quote.available.map(line=>{
                            const row=$('<div class="assist-refund-line">').appendTo(form);
                            const description=$('<div>').appendTo(row);
                            $('<strong>').text(line.name).appendTo(description);
                            if(line.returned===0)
                                $('<small>').text('Purchased and available: '+line.quantity).appendTo(description);
                            else if(!showBalance(description,line))
                                $('<small>').text('Available to return: '+line.quantity).appendTo(description);
                            const stepper=$('<div class="assist-cart-stepper">').appendTo(row);
                            const step=(delta,label,symbol)=>$('<button type="button">')
                                .attr({'data-refund-step':delta,'aria-label':label+' return quantity for '+line.name})
                                .text(symbol).appendTo(stepper).on('click',()=>adjust(delta));
                            const minus=step(-1,'Decrease','−');
                            const input=$('<input type="number" inputmode="decimal" min="0" step="0.001" required>')
                                .attr({max:line.quantity,'aria-label':'Return quantity for '+line.name}).val(draft?(draft.selection.find(item=>item.key===line.key)?.quantity ?? 0):line.quantity).appendTo(stepper);
                            const plus=step(1,'Increase','+');
                            const effect=effects.get(line.key);
                            let condition;
                            if(quote.can_mark_damaged){
                                condition=$('<select class="assist-condition">').attr('aria-label','Condition of '+line.name).appendTo(row);
                                $('<option value="good">').text(effect?.tracked===false?'Good':effect?'Restock +'+effect.restock:'Good').appendTo(condition);
                                $('<option value="damaged">').text('Damaged · No restock').appendTo(condition);
                                condition.val(effect?.damaged || quote.damage_requested?'damaged':'good');
                                condition.on('change',()=>input.trigger('input'));
                                input.on('input',()=>condition.find('option:first').text(i18n.t('lang_good', 'Good')));
                            }else if(effect)$('<small>').text(impact(effect)).appendTo(description);
                            function refresh(){
                                const value=input[0].valueAsNumber;
                                condition?.prop('disabled',input.prop('disabled') || !(value>0));
                                minus.prop('disabled',input.prop('disabled') || !(value>0));
                                plus.prop('disabled',input.prop('disabled') || value>=line.quantity);
                            }
                            function adjust(delta){
                                if(input.prop('disabled'))return;
                                const units=Math.round((input[0].valueAsNumber||0)*1000)+delta*1000;
                                const value=Math.max(0,Math.min(line.quantity,units/1000));
                                if(value!==input[0].valueAsNumber)input.val(value).trigger('input');
                                if(!document.activeElement || document.activeElement===document.body)input.trigger('focus');
                            }
                            input.on('input',refresh).on('keydown',event=>{
                                if(event.originalEvent?.isComposing)return;
                                if(event.key==='ArrowUp'||event.key==='ArrowDown'){
                                    event.preventDefault();
                                    adjust(event.key==='ArrowUp'?1:-1);
                                }
                            }).on('wheel',event=>{if(document.activeElement===input[0])event.preventDefault();});
                            refresh();
                            return {key:line.key,input,condition,lock:disabled=>{input.prop('disabled',disabled);refresh();}};
                        });
                        // Bulk edits use the same inputs and invalidate the previous quote.
                        // Only the remaining quantity is eligible after a partial return.
                        const bulk=$('<div class="assist-refund-bulk">');
                        if(fields.length>1 || draft)bulk.prependTo(form);
                        function quantityAction(name,label,all){
                            $('<button type="button">').attr('data-refund-quantity',name).text(label)
                                .appendTo(bulk).on('click',()=>{
                                    if(fields.some(field=>field.input.prop('disabled')))return;
                                    for(const {input} of fields){
                                        const quantity=all ? Number(input.attr('max')) : 0;
                                        if(input[0].valueAsNumber!==quantity)input.val(quantity).trigger('input');
                                    }
                                });
                        }
                        quantityAction('all',i18n.t('lang_select_all', 'Select all'),true);
                        quantityAction('clear',i18n.t('lang_clear_title', 'Clear'),false);
                        const update=$('<button type="submit">').text(i18n.t('lang_preview_selected_items', 'Preview selected items')).appendTo(form);
                        function unlock(){
                            update.prop('disabled',false);
                            form.find('.assist-refund-selection button, .assist-refund-bulk button').prop('disabled',false);
                            preview.prop('disabled',false);
                            fields.forEach(field=>field.lock(false));
                        }
                        function compactReview(current){
                            const changes=new Map((current.stock_effects||[]).map(e=>[e.key,e]));
                            for(const field of fields){
                                const change=changes.get(field.key);
                                field.condition?.find('option:first').text(change?.tracked && !change.damaged?'Restock +'+change.restock:'Good');
                            }
                            if(!draft && (current===quote || fields.length===1))return;
                            preview.prop('hidden',true);
                            form.children().prop('hidden',true);
                            const summary=$('<div class="assist-refund-selection">').appendTo(form);
                            const kept=[];
                            fields.forEach(({input},index)=>{
                                const qty=input[0].valueAsNumber;
                                const line=quote.available[index];
                                if(qty>0){
                                    $('<strong>').text(qty+' × '+line.name).appendTo(summary);
                                    const effect=changes.get(line.key);
                                    if(effect)$('<span>').text(impact(effect)).appendTo(summary);
                                    if(line.returned>0)showBalance(summary,line);
                                }
                                const balance=Math.round((line.quantity-qty)*1000)/1000;
                                if(balance>0)kept.push(balance+' × '+line.name);
                            });
                            if(kept.length){
                                const remaining=$('<div class="assist-refund-kept">').appendTo(summary);
                                $('<b>').text(i18n.t('lang_stays_on_the_bill', 'Stays on the bill')).appendTo(remaining);
                                for(const label of kept)$('<div>').text(label).appendTo(remaining);
                            }
                            $('<button type="button">').text(i18n.t('lang_edit_quantities', 'Edit quantities')).appendTo(summary).on('click',()=>{
                                confirm?.remove();
                                summary.remove();
                                form.children().prop('hidden',false);
                                status.text(i18n.t('lang_select_quantities_and_preview_the_new_amou', 'Select quantities and preview the new amount.'));
                                (fields.find(f=>f.input[0].valueAsNumber>0)||fields[0]).input.trigger('focus');
                            });
                        }
                        if(!choosing){
                            offerConfirmation(quote,unlock);
                            compactReview(quote);
                            if(event.originalEvent?.detail===0)focusReview();
                            else if(details.is(':visible')){
                                const bounds=feed[0].getBoundingClientRect();
                                const review=details[0].getBoundingClientRect();
                                if(review.bottom>bounds.bottom || review.top<bounds.top)
                                    feed[0].scrollTop+=review.top-bounds.top-6;
                            }
                        }else if(details.is(':visible')){
                            title.attr('tabindex','-1')[0].focus({preventScroll:true});
                            const bounds=feed[0].getBoundingClientRect();
                            const review=details[0].getBoundingClientRect();
                            feed[0].scrollTop+=review.top-bounds.top;
                        }
                        update.attr('aria-describedby',status[0].id);
                        form.on('input',()=>{
                            fields[0]?.input.removeAttr('aria-invalid aria-describedby');
                            confirm?.remove();
                            status.text(i18n.t('lang_preview_the_selected_quantities_to_see_the', 'Preview the selected quantities to see the refund amount.'));
                        });
                        form.on('submit',async event=>{
                            event.preventDefault();
                            const selection=fields.map(({key,input,condition})=>({key,quantity:input[0].valueAsNumber,
                                ...(condition?.val()==='damaged'?{condition:'damaged'}:{})})).filter(line=>line.quantity>0);
                            if(!selection.length){
                                status.text(i18n.t('lang_choose_at_least_one_item_to_return', 'Choose at least one item to return.'));
                                if(fields.length)focusReview(fields[0].input.attr({'aria-invalid':'true','aria-describedby':status[0].id}));
                                return;
                            }
                            const keyboard=document.activeElement?.matches(':focus-visible');
                            confirm?.remove();update.prop('disabled',true);preview.prop('disabled',true);
                            bulk.find('button').prop('disabled',true);
                            fields.forEach(field=>field.lock(true));
                            try{
                                const partial=await request(endpoint,{selection,refund_turn:payload.refund_turn,expected_return_count:quote.expected_return_count,expected_version:quote.expected_version ?? draft?.expected_version});
                                if(!active())return;
                                offerConfirmation(partial,unlock);
                                compactReview(partial);
                                status.text('Refund for selected items: '+partial.currency+' '+Number(partial.return_amount).toFixed(partial.currencyDigits ?? 2)+'.');
                                if(details[0].isConnected && details.is(':visible')){
                                    const bounds=feed[0].getBoundingClientRect();
                                    // Keep the current decision visible, even with older receipts below it.
                                    const top=title[0].getBoundingClientRect().top;
                                    const bottom=(confirm?.[0] || update[0]).getBoundingClientRect().bottom;
                                    if(bottom>bounds.bottom)feed[0].scrollTop+=Math.ceil(bottom-bounds.bottom);
                                    else if(top<bounds.top && bottom-top<=bounds.height)feed[0].scrollTop-=Math.ceil(bounds.top-top);
                                }
                            }catch(error){previewError(error);}
                            finally{
                                unlock();
                                if(keyboard && update.is(':visible'))focusReview(update);
                                else if(keyboard && !details.find('.assist-refresh-return').length)focusReview();
                            }
                        });
                    }catch(error){
                        previewError(error);
                        if(error.status!==409)preview.prop('hidden',false).text(i18n.t('lang_retry_refund_preview', 'Retry refund preview'));
                    }
                    finally{this.disabled=false;}
                });
            }
            const href='#/sales/'+payload.receipt_context+(returning?'/return':'/edit');
            const label=returning?i18n.t('lang_return_sale','Return Sale'):i18n.t('lang_edit_this_bill','Edit this bill');
            const saleLink=recordLink(actions,href,label).prop('hidden',!!payload.refund_request?.damage).on('click',event=>{
                if(!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey)setOpen(false);
            });
        }
        if(payload.customerId && /^[a-f\d]{24}$/i.test(payload.customerId)){
            const actions=$('<div class="assist-record-actions">').appendTo(recordHost);
            recordLink(actions,'#/customers/'+payload.customerId,i18n.t('lang_view_details','View details'));
        }
        if(payload.itemId && /^[a-f\d]{24}$/i.test(payload.itemId)){
            const actions=$('<div class="assist-record-actions">').appendTo(recordHost);
            viewItem(payload.itemId,actions);
            recordLink(actions,'#/items/'+payload.itemId,i18n.t('lang_open_item','Open Item'));
        }
        if(!payload.taxId)return;
        const revision=turn;
        $('<button type="button">').text(i18n.t('lang_view_tax_rate', 'View tax rate')).appendTo(feed).on('click',async()=>{
            try{
                const tax=await request('tax-rates/'+encodeURIComponent(payload.taxId));
                if(revision===turn)line([tax.name,tax.rate+'%',tax.branch_name].filter(Boolean).join(' · '));
            }catch(error){if(revision===turn)line(error.message);}
        });
    }
    function viewItem(itemId,host=feed){
        if(!itemId)return;
        const revision=turn;
        $('<button type="button" class="assist-inline-action">').text(i18n.t('lang_iv2_view', 'View item')).appendTo(host).on('click',async()=>{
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
                    [i18n.t('lang_stock','Stock'),item.track_inventory===false?i18n.t('lang_not_tracked','Not tracked'):item.available_quantity],
                    [i18n.t('lang_tax','Tax :'),item.tax!=null && String(item.tax).trim()!==''?item.tax+'%':null]
                ]){
                    if(value==null||value==='')continue;
                    $('<dt>').text(label).appendTo(list);
                    $('<dd>').text(value).appendTo(list);
                }
                host[0].scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
                card[0].scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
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
        // Keep one set of links per conversation and destination, including
        // when reopening saved messages. A PDF sample has its own destination.
        const key=offer+'-'+surface;
        if(feed.children('.assist-cloud-options[data-offer="'+key+'"]').length)return;
        const options=$('<div class="assist-cloud-options">').attr('data-offer',key).appendTo(feed);
        $('<a class="assist-cloud-offer" target="_blank" rel="noopener noreferrer">').attr('href',url).text(renew?'Renew Cloud subscription':'Sign up for Cloud').appendTo(options);
        if(!renew&&window.electronAPI?.desktop?.open&&PosnicPro.userACL?.branch?.write)
            $('<button type="button">').text(i18n.t('lang_connect_this_shop_to_cloud', 'Connect this shop to Cloud')).appendTo(options).on('click',async()=>{
                try{await window.electronAPI.desktop.open('cloud');}catch{line('Open Cloud Sync in Desktop Settings to connect this shop.');}
            });
    }
    const search=panel.find('.assist-search input'), historyList=panel.find('.assist-history');
    const historyStatus=panel.find('.assist-history-status');
    let recent=[], historyRevision=0, searchTimer, found=[], searchCursor=null, searching=false, searchError='';
    function savedReportHeader(at,question,refresh=false){
        const header=$('<div class="assist-saved-report">').appendTo(feed);
        const stamp=$('<div>').appendTo(header);
        $('<strong>').text(refresh?i18n.t('lang_assist_report_changed','Report changed'):i18n.t('lang_assist_saved_report','Saved report')).appendTo(stamp);
        const date=new Date(at||NaN);
        if(Number.isFinite(date.getTime())){
            const label=date.toLocaleString(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
            $('<time>').attr('datetime',date.toISOString()).text(label).appendTo(stamp);
        }
        if(!question?.trim()||question.length>1000)return;
        const button=$('<button type="button">').appendTo(header);
        if(refresh)button.attr('data-refresh-purchase','').text(i18n.t('lang_assist_prepare_report','Prepare new report'));
        else button.text(i18n.t('lang_assist_reuse_question','Reuse question'));
        button.on('click',()=>{
            if(!currentChatSession()||!header[0].isConnected)return;
            if(historyInUse()||input.val().length){input.trigger('focus');return;}
            input.val(question).trigger('input').trigger('focus');
        });
    }
    function hasDraft(){
        return Boolean(input.val().trim()||feed.children('.assist-local-file').length);
    }
    function historyInUse(){
        return Boolean(pendingRefund||pendingCash||sending||queue.length||capture||hasDraft());
    }
    function historySwitchBlocked(){
        if(pendingRefund){drawer(false);pendingRefund.focus();return true;}
        if(pendingCash?.awaitingResolution(true)){drawer(false);return true;}
        let notice='';
        if(pendingCash)notice='Finish or cancel the current checkout before opening another chat.';
        else if(sending||queue.length||capture)notice='Finish the current request before opening another chat.';
        else if(hasDraft())
            notice='Send or clear your draft and remove any attachments before opening another chat.';
        if(!notice)return false;
        historyStatus.text(notice);
        return true;
    }
    function renderRecent(){
        const query=search.val().trim().toLocaleLowerCase();
        const focused=historyList[0].contains(document.activeElement)&&document.activeElement.dataset.chat;
        historyList.empty();
        const displayed=new Set();
        // Server pages own question matches. Only supplement with answer-only
        // hits from recent chats already filtered for this operator.
        const entries=query?[...found,...recent]:recent;
        for(const row of entries){
            const messages=row.messages||[],first=messages.find(m=>m.role==='user');
            const contains=text=>String(text||'').toLocaleLowerCase().includes(query);
            if(query&&!row.id&&(messages.some(m=>contains(m.payload?.question))||!messages.some(m=>contains(m.payload?.answer))))continue;
            const id=row.id||row._id,name=String(row.title||first?.payload?.question||'Conversation');
            if(displayed.has(id))continue;
            displayed.add(id);
            const button=$('<button type="button">').attr({'title':name,'aria-label':name,'data-chat':id,'aria-current':id===conversation?'true':'false'}).appendTo(historyList);
            const updated=new Date(row.updated_at||row.updated||NaN);
            if(Number.isFinite(updated.getTime())){
                const stamp=updated.toLocaleString(undefined,{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});
                $('<time>').attr('datetime',updated.toISOString()).text(stamp).appendTo(button);
                button.attr('aria-description',stamp);
            }
            const label=$('<span>').appendTo(button);
            const index=query?name.toLocaleLowerCase().indexOf(query):-1;
            if(index<0)label.text(name);
            else{
                const start=index<=36?0:name.lastIndexOf(' ',index-18)+1||index;
                label.text((start?'…':'')+name.slice(start,index));
                $('<mark>').text(name.slice(index,index+query.length)).appendTo(label);
                label.append(document.createTextNode(name.slice(index+query.length)));
            }
            button.on('click',async()=>{
                if(historySwitchBlocked())return;
                const generation=++historyRevision,revision=turn;
                historyStatus.text(i18n.t('lang_assist_opening_chat','Opening chat…'));
                try{
                    const chat=await request('history/'+encodeURIComponent(id));
                    if(generation!==historyRevision||revision!==turn||panel.find('#assist-drawer').prop('hidden'))return;
                    if(historySwitchBlocked())return;
                    if(chat?._id!==id||!Array.isArray(chat.messages)||!chat.messages.length||
                       chat.messages.some(m=>!m?.payload||typeof m.payload!=='object'||Array.isArray(m.payload)||
                         (m.role==='user'?typeof m.payload.question!=='string':m.role!=='assistant'))){
                        throw Error(i18n.t('lang_assist_chat_incomplete','The saved chat is incomplete.'));
                    }
                    reset();conversation=chat._id;
                    let lastReceipt,question='';
                    for(const message of chat.messages){
                        if(message.role==='assistant' && !validNameReport(message.payload)){
                            line('Run the product review again in this outlet to see current results.');
                            continue;
                        }
                        // Historical editor availability belongs to a previous access check.
                        let payload=message.payload;
                        if(message.role==='assistant' && (!budgetReportValid(payload) || !completeReportGroup(payload))){
                            showReportProblem(payload);
                            continue;
                        }
                        if(message.role==='assistant' && nameReports.has(payload.intent)){
                            payload={...payload,presentation:{...payload.presentation,itemEditor:false,
                                note:'Saved preview. Refresh to check current products and available actions.'}};
                        }
                        if(message.role==='assistant' && payload.receipt_context)receiptContext=payload.receipt_context;
                        if(message.role==='assistant' && (payload.presentation||payload.presentations?.length||payload.recent_sales||payload.sales_summary||payload.invoice_list))
                            savedReportHeader(message.at,question);
                        else if(message.role==='assistant' && payload.intent==='restricted' && typeof payload.purchase_refresh==='string')
                            savedReportHeader(message.at,payload.purchase_refresh,true);
                        if(message.role==='assistant' && payload.receipt_summary){
                            const card=receiptReview(feed,payload,false);
                            if(card && payload.parked_sale)parkedSale(card,payload.parked_sale);
                            else if(card && payload.sale_number){
                                completedReceipt(card,payload,payload.receipt_summary);
                                if(message===chat.messages.at(-1))lastReceipt=card;
                                saleActions(payload.receipt_context,payload.sale_number,card);
                            }
                        }else if(message.role==='assistant' && (payload.invoice_list || payload.intent==='cancelled_invoices'))cancelledInvoiceList(payload,true);
                        else if(payload.recent_sales)recentSales(payload.recent_sales,payload.scope);
                        else if(payload.sales_summary)salesSummary(payload.sales_summary);
                        else if(message.role==='user')line(payload.question,true);
                        else answerLine(payload);
                        if(!payload.receipt_summary && payload.intent==='cash_sale_action' && payload.sale_number)saleActions(payload.receipt_context,payload.sale_number);
                        if(message.role==='user')question=message.payload.question||'';
                        else if(message.role==='assistant'){
                            reportActions(payload,true);
                            if(message===chat.messages.at(-1))stockChoices(payload,turn,conversation);
                            viewSavedRecord(message.payload);
                            refreshKitchenStatus(message.payload.kot_lookup);
                            cloudOffer(message.payload.cloud_offer,question);
                            feedback(message.payload.exchange_id,message.payload.feedback_state);
                        }
                    }
                    input.trigger('focus');
                    if(lastReceipt)revealReceiptAction(lastReceipt.children('.assist-record-actions').last()[0]);
                }catch(error){if(generation===historyRevision&&revision===turn)historyStatus.text(error.message+' Select the chat to try again.');}
            });
        }
        const message=searchError||(searching?(query?'Searching…':'Loading chats…'):!displayed.size?(query?'No matching chats.':'No recent chats.'):displayed.size+' '+(displayed.size===1?'chat':'chats'));
        historyStatus.text(message);
        if(!displayed.size&&!searching&&!searchError&&query&&!searchCursor){
            $('<p class="assist-history-hint">').text(i18n.t('lang_assist_history_hint','Try fewer words from a question, such as a product name or receipt number.')).appendTo(historyList);
            $('<button type="button" class="assist-history-more">').text(i18n.t('lang_assist_clear_search','Clear search'))
                .appendTo(historyList).on('click',()=>search.val('').trigger('focus').trigger('input'));
        }
        if(searchError||searchCursor){
            const more=$('<button type="button" class="assist-history-more">').text(searchError?'Try again':query?'More results':'Older chats')
                .prop('disabled',searching).appendTo(historyList);
            more.on('click',()=>searchQuestions(searchCursor,true));
        }
        if(focused){
            const same=historyList.find('[data-chat]').filter(function(){return this.dataset.chat===focused;});
            (same.length?same:search).trigger('focus');
        }
    }
    let searchRevision=0;
    async function searchQuestions(before,advance=false){
        const generation=++searchRevision,revision=turn,query=search.val().trim();
        const offset=historyList.find('[data-chat]').length;
        if(advance)search.trigger('focus');
        searching=true;searchError='';renderRecent();
        try{
            const route=query?'history/manage?q='+encodeURIComponent(query)+'&order=updated':'history?page=1';
            const result=await request(route+(before?'&before='+encodeURIComponent(before):''));
            if(generation!==searchRevision||revision!==turn)return;
            // Older clients return a list. Validate the whole page before replacing
            // previous results so retry can use the same cursor after a bad page.
            const page=Array.isArray(result)?{chats:result,next:null}:result;
            if(!Array.isArray(page?.chats)||page.chats.some(row=>
                !row||typeof (row.id||row._id)!=='string' || !(row.id||row._id).trim() ||
                (row.messages!=null&&(!Array.isArray(row.messages)||row.messages.some(m=>!m||typeof m!=='object'))))){
                throw Error(i18n.t('lang_assist_history_unavailable','Could not load chat history.'));
            }
            if(query)found=before?found.concat(page.chats):page.chats;
            else recent=before?recent.concat(page.chats):page.chats;
            searchCursor=page.next;
        }catch(error){
            if(generation===searchRevision)searchError=error.message;
        }finally{
            if(generation===searchRevision&&revision===turn){
                searching=false;renderRecent();
                if(advance&&document.activeElement===search[0]){
                    const rows=historyList.find('[data-chat]');
                    (searchError?historyList.find('.assist-history-more'):rows.eq(Math.min(offset,rows.length-1))).trigger('focus');
                }
            }
        }
    }
    function resetSearch(){
        clearTimeout(searchTimer);searchRevision++;found=[];searchCursor=null;searching=false;searchError='';
    }
    const recentActions=$('<button type="button" class="assist-recent-actions">').text(i18n.t('lang_recent_actions', 'Recent actions'))
        .prop('hidden',true).insertBefore(search.closest('.assist-search')).on('click',()=>{
            if(!access.cloud)return;
            drawer(false);
            input.trigger('focus');
            enqueue({text:'Show my recent AI Assist actions'});renderQueue();drain();
        });
    function openHistory(){
        recentActions.prop('hidden',!access.cloud);
        historyRevision++;resetSearch();drawer(true);search.val('').trigger('focus');recent=[];
        return searchQuestions(null);
    }
    search.on('input',()=>{
        historyRevision++;resetSearch();
        if(!search.val().trim()){recent=[];return searchQuestions(null);}
        searching=true;renderRecent();
        searchTimer=setTimeout(()=>searchQuestions(null),200);
    }).on('keydown',e=>{
        if(e.originalEvent?.isComposing)return;
        if(['ArrowDown','Enter'].includes(e.key)){e.preventDefault();historyList.find(e.key==='Enter'?'button[data-chat]':'button:enabled').first().trigger(e.key==='Enter'?'click':'focus');}
    });
    historyList.on('keydown','button',function(e){
        if(e.originalEvent?.isComposing||e.ctrlKey||e.metaKey||e.altKey)return;
        if(e.key==='Home'||e.key==='End'){
            e.preventDefault();
            historyList.find('button:enabled').eq(e.key==='Home'?0:-1).trigger('focus');
        }else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
            e.preventDefault();
            const next=e.key==='ArrowDown'?$(this).next(':enabled'):$(this).prev(':enabled');
            (next.length?next:e.key==='ArrowUp'?search:$(this)).trigger('focus');
        }
    });
    // Keep Tab inside the foremost overlay. The floating chat itself is non-modal.
    // Keep page navigation inside a focused transcript, without taking
    // keyboard shortcuts from the report, editor or payment controls.
    feed.on('keydown',e=>{
        if(e.target!==feed[0] || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.originalEvent?.isComposing)return;
        const log=feed[0],step=Math.max(1,log.clientHeight-32);
        const offsets={Home:0,End:log.scrollHeight,PageUp:log.scrollTop-step,PageDown:log.scrollTop+step};
        if(!Object.hasOwn(offsets,e.key))return;
        e.preventDefault();
        log.scrollTop=offsets[e.key];
    });
    panel.on('keydown',e=>{
        if(e.originalEvent?.isComposing)return;
        if(e.key==='Tab'){
            const drawerPanel=panel.find('#assist-drawer');
            const active=openPicker?picker:!drawerPanel.prop('hidden')?drawerPanel:panel.hasClass('assist-expanded')?panel:null;
            if(!active)return;
            const controls=active.find('button:enabled,input:enabled,textarea:enabled,select:enabled,a[href],summary,[tabindex]')
                .filter(':visible').filter(function(){return this.tabIndex>=0&&!this.closest('[inert]');});
            if(!controls.length)return;
            const current=controls.index(document.activeElement);
            // A programmatically focused heading or status is not a tab stop.
            // Let Tab continue from its position unless it would leave the dialog.
            if(current<0 && active[0].contains(document.activeElement)){
                const direction=e.shiftKey?Node.DOCUMENT_POSITION_PRECEDING:Node.DOCUMENT_POSITION_FOLLOWING;
                if(controls.toArray().some(el=>document.activeElement.compareDocumentPosition(el)&direction))return;
            }
            if(current<0||current===(e.shiftKey?0:controls.length-1)){
                e.preventDefault();
                controls.eq(e.shiftKey?-1:0).trigger('focus');
            }
            return;
        }
        if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();openHistory();}
        if(e.key==='Escape'){e.preventDefault();if(!panel.find('#assist-drawer').prop('hidden')){drawer(false);input.trigger('focus');}else if(panel.hasClass('assist-expanded')){setExpanded(false);expand.trigger('focus');}else{dismissChat();}}
    });
    panel.on('click','[data-do]',async function(){
        const action=this.dataset.do, revision=turn;
        try {
            if(action==='fresh'){if(pendingRefund)return pendingRefund.focus();if(pendingCash?.awaitingResolution())return;reset();input.trigger('focus');return;}
            if(action==='close'){dismissChat();return;}
            if(action==='attach'&&access.cloud&&currentChatSession())return pick();
            if(action==='mic'&&access.voice&&currentChatSession()){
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
                    if(revision!==turn||capture!==current||!currentChatSession())return;
                    if(!pcm){voiceMessage('No speech captured.');return;}
                    voiceMessage('Transcribing…');
                    const result=await request('dictate',{pcm});
                    if(revision===turn&&capture===current){
                        const combined=[input.val(),result.text].filter(Boolean).join(' ');
                        input.val(combined).trigger('input').trigger('focus');
                        voiceMessage(combined.length>1000?'':result.text?'Review the text and press Send.':'No speech recognized.');
                    }
                }catch(error){if(revision===turn&&capture===current&&currentChatSession())voiceMessage(error.message||'Microphone unavailable. You can still type.');}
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
        const validChatId=value=>typeof value==='string'&&/^[a-f\d]{24}$/i.test(value);
        async function refresh(append){
            // A reopened dialog must never offer stale deletion controls while loading.
            if(!append){
                list.empty();
                more.removeData('cursor').prop('hidden',true);
                root.find('[data-clear-chats]').prop('hidden',true);
            }
            const page=await request('history/manage'+(append?'?before='+encodeURIComponent(more.data('cursor')):''));
            if(scope!==scopeRevision||PosnicPro.local.get('branch_id_set')!==outlet)return;
            if(!Array.isArray(page?.chats)||page.chats.some(chat=>!validChatId(chat?.id)||typeof chat.title!=='string')){
                throw Error(i18n.t('lang_assist_history_unavailable','Could not load chat history.'));
            }
            for(const chat of page.chats){
                const row=$('<div class="assist-managed-chat">').appendTo(list);
                $('<span>').text(chat.title).attr('title',chat.title).appendTo(row);
                $('<button type="button" data-remove-chat>').text(i18n.t('lang_delete', 'Delete')).data('chat',chat).attr('aria-label','Delete '+chat.title).appendTo(row);
            }
            more.data('cursor',page.next).prop('hidden',!page.next);
            root.find('[data-clear-chats]').prop('hidden',!list.children().length);
            if(!list.children().length)status.text(i18n.t('lang_no_saved_chats_in_this_outlet', 'No saved chats in this outlet.'));
        }
        root.data('loading',true);status.empty();
        try{
            if(button.is('[data-manage-chats],[data-more-chats]'))return await refresh(button.is('[data-more-chats]'));
            const clearAll=button.is('[data-clear-chats]');
            const chat=clearAll?null:button.data('chat'),id=chat?.id;
            if(!clearAll&&!validChatId(id)){
                status.text(i18n.t('lang_reload_chat_history_before_deleting_this_c', 'Reload chat history before deleting this conversation.'));
                return;
            }
            if((clearAll||id===conversation)&&historyInUse()){
                status.text(pendingRefund?'Verify the pending refund before deleting this conversation.':
                    'Finish your current task or clear your draft before deleting this conversation.');
                return;
            }
            if(!confirm(chat?'Delete “'+chat.title+'” from your local history?':'Clear all your local chats in this outlet?'))return;
            await request(clearAll?'history':'history/'+encodeURIComponent(id),undefined,'DELETE');
            if(scope!==scopeRevision||PosnicPro.local.get('branch_id_set')!==outlet)return;
            if((clearAll||conversation===id)&&!historyInUse())reset();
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
            let reviewed,exchange;
            const checkScope=()=>{
                if(scope!==scopeRevision||currentChat!==conversation)throw Error('The active chat or outlet changed. Reopen Help & feedback.');
            };
            dialog.data('assistPreview',function(){
                checkScope();
                const chat=feed.children('.assist-answer,.assist-user').not('.assist-device-only').map(function(){return ($(this).hasClass('assist-user')?'Operator: ':'AI Assist: ')+$(this).text();}).get().join('\n');
                reviewed=!chat?'No messages in the current chat.':chat.length>80000?'[Most recent part of the displayed conversation]\n'+chat.slice(-79920):chat;
                exchange=feed.children('.assist-rating').last().data('exchange');
                return reviewed;
            });
            dialog.data('assistSubmit',async function(data,transcript){
                checkScope();
                if(!reviewed || !transcript?.trim())throw Error('Review the conversation before sending.');
                // A redacted attachment must not link back to the original messages.
                const links=transcript===reviewed?{conversation_id:currentChat,exchange_id:exchange}:{};
                return request('support',{email:data.email,detail:[data.category,data.name,data.comment].filter(Boolean).join('\n'),...links,transcript});
            });
        }
        dialog.one('hidden.bs.modal',()=>{if(source.isConnected)source.focus();}).modal('show');
    });
    function refreshApprovalButtons(){
        const readOnly=access.mode==='read'||!access.cloud;
        if(changingAccess || readOnly)feed.find('[data-catalog-edit]').parent().remove();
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
            this.disabled=Boolean(changingAccess)||readOnly||this.getAttribute('aria-busy')==='true'||
                this.hasAttribute('data-checkout-processing')||this.hasAttribute('data-filtered-batch')||Boolean(this.closest('[data-invalid-cash]'));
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
            // Load as a script so a missing asset is never evaluated as document text.
            zipLibrary ||= new Promise((resolve,reject)=>{
                const script=document.createElement('script');
                script.src='script/lazy/assist-jszip.js';
                script.onload=script.onerror=()=>{
                    script.remove();
                    if(window.JSZip?.loadAsync)resolve();
                    else reject(Error(i18n.t('lang_assist_reader_unavailable','Could not load the file reader. Choose the file again to retry.')));
                };
                document.head.appendChild(script);
            }).catch(error=>{zipLibrary=null;throw error;});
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
        const source=Array.from(doc.getElementsByTagNameNS('*','row')).filter((row,i)=>
            i===0||row.getElementsByTagNameNS('*','f').length||row.textContent.trim());
        const styleFile=zip.file('xl/styles.xml'),formats=new Map(),styles=[];
        if(styleFile){
            const stylesXml=await xmlPart(styleFile);
            for(const format of stylesXml.getElementsByTagNameNS('*','numFmt'))
                formats.set(Number(format.getAttribute('numFmtId')),format.getAttribute('formatCode')||'');
            const cells=stylesXml.getElementsByTagNameNS('*','cellXfs')[0];
            for(const style of cells?.getElementsByTagNameNS('*','xf')||[])
                styles.push(Number(style.getAttribute('numFmtId')||0));
        }
        const invalid=new Set(),styledNumbers=new Set(),percentages=new Set(),rowNumbers=[];
        const labelled=new Set();
        let unlabelledRow;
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
                if(raw&&(!type||type==='n')){
                    const style=Number(cell.getAttribute('s')||0),format=styles[style]??(style===0?0:null);
                    if(format!==0||!/^\d{1,15}$/.test(raw))styledNumbers.add(key);
                    if(format===9||format===10||formats.get(format)?.includes('%'))percentages.add(key);
                    if(format===null||(format>=14&&format<=22)||(format>=45&&format<=47)||
                        /[ydhs]/i.test((formats.get(format)||'').replace(/"[^"]*"|\[[^\]]*\]/g,'')))invalid.add(key);
                }
                values[col]=type==='s'?strings[Number(raw)]||'':type==='inlineStr'?cell.textContent:raw;
                if(!r&&values[col].trim())labelled.add(col);
                if(r&&!labelled.has(col)&&(values[col].trim()||invalid.has(key)))unlabelledRow??=number;
            }
            return values;
        });
        return {rows,rowNumbers,invalid,styledNumbers,percentages,unlabelledRow,importable:sheets.length===1&&source.length<=501};
    }
    function spreadsheetActions(card,sheet,revision){
        // Keep these explicit names aligned with ai-assist-files. Never infer a selling price from "Price".
        const aliases=new Map([['sku','itemid'],['item_id','itemid'],['item_name','name'],['barcode','barcode_id']]);
        const {rows}=sheet,headers=(rows[0]||[]).map(value=>{
            const key=value.trim().toLowerCase().replace(/\s+/g,'_');
            return aliases.get(key)||key;
        });
        if(!sheet.importable||rows.length<2||rows.length>501){
            $('<small>').text(i18n.t('lang_for_import_use_one_worksheet_with_a_header', 'For import, use one worksheet with a header and 1 to 500 data rows.')).appendTo(card);return;
        }
        let options=0;
        function offer(fields,label){
            const columns=fields.map(field=>headers.indexOf(field));
            if(columns.some((col,i)=>col<0||headers.lastIndexOf(fields[i])!==col))return;
            options++;
            $('<button type="button" data-sheet-choice>').text(label).appendTo(card).on('click',async function(){
                if(this.disabled||revision!==turn||!card[0].isConnected)return;
                const choices=card.find('[data-sheet-choice]').prop('disabled',true);
                card.find('.assist-sheet-error').remove();
                const area=$('<div class="assist-sheet-review">').appendTo(card);
                $('<p role="status">Checking selected columns…</p>').appendTo(area);
                const reset=message=>{
                    area.remove();
                    if(revision!==turn||!card[0].isConnected)return;
                    choices.prop('disabled',false);
                    if(message)$('<p class="assist-sheet-error" role="alert">').text(message).appendTo(card);
                    this.focus();
                };
                try{
                    if(sheet.unlabelledRow)
                        throw Error('Row '+sheet.unlabelledRow+' has data in a column without a header. Add a header or clear the extra cells.');
                    const extracted=[fields,...rows.slice(1).map((row,i)=>columns.map((col,j)=>{
                        if(sheet.invalid?.has('0,'+col)||sheet.invalid?.has((i+1)+','+col))
                            throw Error('Paste values in the selected columns before importing row '+(sheet.rowNumbers?.[i+1]??i+2)+'.');
                        if(['itemid','barcode_id','hsncode'].includes(fields[j])&&sheet.styledNumbers?.has((i+1)+','+col))
                            throw Error('Store the identifier in row '+(sheet.rowNumbers?.[i+1]??i+2)+' as text to preserve its displayed digits.');
                        if(sheet.percentages?.has((i+1)+','+col))
                            throw Error('Row '+sheet.rowNumbers[i+1]+' uses a percentage format for '+fields[j]+'. Enter a plain number instead.');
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
                        ...(rowNumbers?.some((n,i)=>n!==i+2)?{rowNumbers}:{})},area,this,null,reset);
                }catch(error){reset(error.message);}
            });
        }
        offer(['itemid','selling_price'],'Review SKU and selling price only');
        const locations=headers.includes('stock_locations');
        offer(locations?[...importFields,'stock_locations']:importFields,
            'Review 18 item import columns'+(locations?' + '+i18n.t('lang_stock_locations','Stock locations'):''));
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
        const reportPage=/\b(?:invoices?|sales|orders?|items?|customers?|reports?|transactions?)\b/i.test(question) && /\bpage\s+\d+\b/i.test(question);
        if(reportPage && !/\b(file|document|pdf|attachment|spreadsheet|attached|uploaded)\b/i.test(question))return false;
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
    function showCatalogChanges(card, changes,prices=false){
        const wrapper=$('<div class="assist-import-preview" role="region" tabindex="0" aria-label="Review product changes" data-t-aria-label="lang_review_product_changes">').appendTo(card);
        const table=$('<table class="assist-catalog-changes">').appendTo(wrapper);
        $('<caption>').text(prices?'Selling price review':'Proposed catalogue changes').appendTo(table);
        const head=$('<tr>').appendTo($('<thead>').appendTo(table));
        for(const label of (prices?['Row','Product / SKU','Action','Current','Proposed']:['Row','Product / SKU','Action','Selling price','Stock'])){
            $('<th scope="col">').text(label).appendTo(head);
        }
        const body=$('<tbody>').appendTo(table);
        const nav=$('<div>').appendTo(card);
        const prev=$('<button type="button" class="btn btn-outline-secondary btn-sm">').text(i18n.t('lang_previous', 'Previous')).appendTo(nav);
        const status=$('<span class="mx-2" aria-live="polite">').appendTo(nav);
        const next=$('<button type="button" class="btn btn-outline-secondary btn-sm">').text(i18n.t('lang_next', 'Next')).appendTo(nav);
        const pages=Math.ceil(changes.length/10);
        let page=0,saved=false;
        function render(){
            body.empty();
            for(const item of changes.slice(page*10,page*10+10)){
                const row=$('<tr>').appendTo(body);
                const change=(before,after)=>item.action==='create'||before===after?after:(before??'Unknown')+' → '+after;
                const values=prices?
                    [item.before===item.after?'No change':saved?'Reviewed':'Update',item.before??'Unknown',item.after]:
                    [item.action==='create'?(saved?'Created':'Create'):(saved?'Updated':'Update'),change(item.priceBefore,item.priceAfter),change(item.stockBefore,item.stockAfter)];
                for(const value of [item.row,[item.name,item.sku].filter(Boolean).join(' · '),...values]){
                    $('<td>').attr('data-field',head[0].cells[row[0].cells.length].textContent).text(value).appendTo(row);
                }
                if(!prices&&item.taxAfter){
                    const taxLabel=tax=>{
                        if(tax?.rate==null)return i18n.t('lang_unknown','Unknown');
                        const basis=tax.type==='inclusive'?i18n.t('lang_inclusive','Inclusive'):
                            tax.type==='exclusive'?i18n.t('lang_exclusive','Exclusive'):i18n.t('lang_unknown','Unknown');
                        return tax.rate+'% '+basis;
                    };
                    const before=taxLabel(item.taxBefore),after=taxLabel(item.taxAfter);
                    const tax=item.action==='create'||before===after?after:before+' → '+after;
                    $('<div>').text(i18n.t('lang_module_tax','Tax')+' · '+tax).appendTo(row[0].cells[1]);
                }
                if(!prices&&item.locationsAfter?.length){
                    const before=item.locationsBefore?.join(' · ')||'—';
                    const after=item.locationsAfter.join(' · ');
                    const locations=item.action==='create'||before===after?after:before+' → '+after;
                    $('<div>').text(i18n.t('lang_stock_locations','Stock locations')+' · '+locations).appendTo(row[0].cells[1]);
                }
            }
            wrapper.scrollTop(0);
            prev.prop('disabled',page===0);
            next.prop('disabled',page===pages-1);
            status.text('Page '+(page+1)+' of '+pages);
        }
        function move(delta){
            page+=delta;
            render();
            wrapper.scrollLeft(0).attr('aria-label',table.find('caption').text()+' · '+status.text());
            wrapper[0].focus();
        }
        prev.on('click',()=>move(-1));
        next.on('click',()=>move(1));
        nav.toggle(pages>1);
        render();
        return caption=>{
            saved=true;
            if(prices){
                head.children().eq(3).text(i18n.t('lang_before', 'Before'));
                head.children().eq(4).text(i18n.t('lang_requested', 'Requested'));
            }
            table.find('caption').text(caption);
            wrapper.attr('aria-label',caption);
            render();
        };
    }
    function showRecoveries(rows){
        for(const row of rows){
            if(feed.find('[data-import-review]').toArray().some(b=>b.dataset.importReview===row.review))continue;
            start.prop('hidden',true);
            const card=$('<section class="assist-import-recovery assist-invoice">').appendTo(feed);
            $('<strong>').text(row.audit?'Finish the import audit':'Check an unfinished import').appendTo(card);
            $('<span>').text((row.invoice?'Invoice':'Catalog')+' · '+row.name+
                (row.count>1?' + '+(row.count-1)+' more':'')).appendTo(card);
            const status=$('<small role="status">').text('Review available until '+
                new Date(row.expires).toLocaleTimeString()).appendTo(card);
            const button=$('<button type="button">').text(i18n.t('lang_review_import', 'Review import')).appendTo(card);
            button.on('click',async function(){
                if(this.disabled||changingAccess||access.mode==='read'||!access.cloud)return;
                const revision=turn;
                this.disabled=true;
                try{
                    const result=await request('files/'+encodeURIComponent(row.review)+'/recovery');
                    if(!card[0].isConnected||revision!==turn||!access.cloud)return;
                    await reviewFile(revision,{extension:result.invoice?'invoice':'csv'},card,this,result);
                    button.remove();
                    card.children('span').remove();
                    card.find('[data-pending-file]').trigger('focus');
                }catch(error){status.text(error.message);}
                finally{this.disabled=false;}
            });
        }
    }
    async function reviewFile(revision,payload,card,previewButton,restored,resetSheet){
        if(!access.cloud||revision!==turn||!card[0].isConnected)return;
        const result=restored||await request('files/preview',payload);
        if(!access.cloud||revision!==turn||!card[0].isConnected)return;
        if(resetSheet)card.empty();
        const priceReview=result.kind==='prices'&&result.priceRows?.length;
        const summary=$('<p role="status">').text(priceReview?result.answer.split('\n')[0]:result.answer).appendTo(card);
        let auditPending=result.recovery==='audit',interrupted=result.recovery==='rows';
        const changesHost=priceReview||result.changes?.length?$('<div>').appendTo(card):null;
        const showSaved=changesHost?showCatalogChanges(changesHost,priceReview?result.priceRows:result.changes,Boolean(priceReview)):null;
        if(auditPending)showSaved?.('Saved products · Audit pending');
        if(interrupted)changesHost?.find('caption').text(i18n.t('lang_import_awaiting_verification', 'Import awaiting verification'));
        const back=resetSheet?$('<button type="button">').text(i18n.t('lang_back_to_file', 'Back to file')).appendTo(card).on('click',()=>resetSheet()):null;
        const focusSummary=()=>{if(resetSheet)summary.attr('tabindex','-1')[0].focus();};
        if(result.review)$('<button type="button" data-pending-file>').attr('data-import-review',result.review).text(auditPending?'Finish audit':interrupted?'Resume import':result.kind==='prices'?'Approve price updates':payload.extension==='png'?'Approve photo':'Approve import').appendTo(card).on('click',async function(){
            if(this.disabled||changingAccess||!access.cloud||access.mode==='read'||revision!==turn||!card[0].isConnected)return;
            back?.remove();
            const attachment=card.closest('.assist-local-file');
            const remove=attachment.find('.assist-file-header button');
            remove.prop('disabled',true);
            if(resetSheet)summary.text('Saving changes…').attr('role','status');
            if(payload.extension==='invoice')card.trigger('invoice-submit');
            this.removeAttribute('data-pending-file');
            this.disabled=true;
            try{
                const applied=await request('files/'+encodeURIComponent(result.review)+'/confirm',{});
                if(revision!==turn)return;
                if(result.kind==='prices'){
                    showSaved?.('Reviewed selling prices');
                    summary.text(applied.answer);
                    focusSummary();
                    this.remove();
                    return;
                }
                if(restored)card.children('strong,small').remove();
                if(result.kind==='import')showSaved?.('Imported products');
                if(payload.extension==='invoice'){
                    summary.text(i18n.t('lang_products_added_at_zero_stock_record_the_de', 'Products added at zero stock. Record the delivery separately in Receiving.'));
                    recordLink($('<div class="assist-record-actions">').appendTo(card),'#/receivings/new','Record delivery')
                        .on('click',()=>setOpen(false));
                    card.trigger('invoice-saved');
                    this.remove();
                }
                if(result.kind==='import'&&payload.extension!=='invoice'){
                    summary.text(applied.answer);
                    if(resetSheet){this.remove();focusSummary();return;}
                    this.remove();
                }
                line(applied.answer);
            }
            catch(error){
                if(revision!==turn||!card[0].isConnected)return;
                if(error.code==='import_audit_pending')auditPending=true;
                if(error.code==='import_interrupted')interrupted=true;
                if(error.code==='stale_catalog_review')interrupted=false;
                if(auditPending||interrupted){
                    if(auditPending)showSaved?.('Saved products · Audit pending');
                    else changesHost?.find('caption').text(i18n.t('lang_import_awaiting_verification', 'Import awaiting verification'));
                    summary.text(error.message);
                    this.textContent=auditPending?'Finish audit':'Resume import';
                    this.setAttribute('data-pending-file','');
                    refreshApprovalButtons();
                    this.focus();
                    return;
                }
                if(payload.extension==='invoice')card.trigger('invoice-retry');
                if(['stale_price_review','stale_catalog_review'].includes(error.code)&&previewButton){
                    if(resetSheet)return resetSheet(error.message);
                    changesHost?.remove();
                    summary.text(error.message);
                    this.remove();
                    previewButton.disabled=false;
                }else{
                    if(resetSheet)summary.text(error.message).attr('role','alert');
                    else line(error.message);
                    this.setAttribute('data-pending-file','');
                    refreshApprovalButtons();
                    focusSummary();
                }
            }finally{
                remove.prop('disabled',false);
            }
        });
        refreshApprovalButtons();
        feed.scrollTop(feed[0].scrollHeight);
        if(resetSheet){
            const region=card.find('.assist-import-preview')[0];
            if(region)region.focus();
            else focusSummary();
        }
    }
    function printedLanguage(host){
        const language=$('<select aria-label="Printed language" data-t-aria-label="lang_printed_language">').appendTo(host);
        for(const [code,name] of Object.entries({eng:'English',tam:'Tamil',hin:'Hindi',tel:'Telugu',mal:'Malayalam',kan:'Kannada',ara:'Arabic',fra:'French',spa:'Spanish'})){
            $('<option>').val(code).text(name).appendTo(language);
        }
        return language;
    }
    // Parse only the invoice layouts we can reconcile. Never move a printed
    // line total into the unit cost field when a column is unreadable.
    function invoiceSuggestions(source){
        const products=[],issues=[];
        let expectsTotal=null;
        const amount=token=>{
            if(!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{1,4})?$/.test(token))return null;
            return token.replace(/,/g,'');
        };
        function reconciles(qty,cost,total){
            // Round positive line amounts once at the printed precision (at least cents).
            const scale=s=>(s.split('.')[1]||'').length;
            const units=s=>BigInt(s.replace('.',''));
            const precision=Math.max(2,scale(total));
            const divisor=10n**BigInt(scale(qty)+scale(cost));
            const numerator=units(qty)*units(cost)*10n**BigInt(precision);
            return (numerator+divisor/2n)/divisor===units(total)*10n**BigInt(precision-scale(total));
        }
        source.split(/\r?\n/).forEach((raw,i)=>{
            const line=raw.replace(/\|+/g,' ').trim();
            if(!line)return;
            if(/\b(?:qty|quantity)\b/i.test(line)&&/\b(?:cost|price|rate)\b/i.test(line)){
                expectsTotal=/\b(?:amount|total|value)\b/i.test(line);
                return;
            }
            const issue=reason=>issues.push({line:i+1,raw,reason});
            if(line.length>500)return issue('Check SKU and columns');
            // Keep currency-like SKUs and dimensions such as "12x24" verbatim.
            // Only interpret symbols in the trailing quantity and price columns.
            const [sku,...parts]=line.split(/\s+/);
            const multiply=expectsTotal===false
                ? /(\d)\s*[×x]\s*(?:₹|INR|Rs\.?)?\s*(?=[\d.,]+$)/i
                : /(\d)\s*[×x]\s*(?:₹|INR|Rs\.?)?\s*(?=[\d.,]+(?:\s+[\d.,]+)?$)/i;
            const tail=parts.join(' ')
                .replace(/(?:^|\s)(?:₹|INR|Rs\.?)\s*(?=[\d.,]+(?:\s+(?:(?:₹|INR|Rs\.?)\s*)?[\d.,]+)?$)/gi,' ')
                .replace(multiply,'$1 ');
            const tokens=tail.trim().split(/\s+/);
            if(!sku||/^(?:total|subtotal|invoice|tax|gst|cgst|sgst|igst|discount|balance|grand|net|date|amount)$/i.test(sku)
                ||tokens.length<2||!tokens.some(t=>/\d/.test(t)))return;
            if(products.length>=100)return issue('Limit of 100 products');
            if(!/^[\w.-]{1,120}$/.test(sku))return issue('Check SKU and columns');
            const hasTotal=expectsTotal??(tokens.length>=4&&/^[\d.,]+$/.test(tokens.at(-3)));
            const total=hasTotal?amount(tokens.pop()):null;
            const cost=amount(tokens.pop());
            const qty=tokens.pop();
            const name=tokens.join(' ');
            if(!/[\p{L}]/u.test(name)||name.length>120||!cost||cost.split('.')[0].length>9||
                !/^\d{1,9}(?:\.\d{1,3})?$/.test(qty)||Number(qty)<=0||hasTotal&&!total)
                return issue('Check product, quantity and amounts');
            if(hasTotal&&!reconciles(qty,cost,total))return issue('Quantity × unit cost differs from total');
            products.push({sku,name,qty,cost});
        });
        return {products,issues};
    }
    function invoiceImport(card,revision){
        const launch=$('<button type="button">').text(i18n.t('lang_import_invoice_products', 'Import invoice products')).appendTo(card);
        card.data('openInvoice',()=>launch.trigger('click'));
        launch.on('click',async()=>{
            if(revision!==turn||!access.cloud)return;
            if(card.hasClass('invoice-active')){
                card.find('.assist-invoice')[0]?.scrollIntoView({block:'start'});
                return;
            }
            launch.hide();
            card.addClass('invoice-active');
            const host=$('<section class="assist-invoice">').insertAfter(launch);
            $('<strong><lang class="lang_supplier_invoice">Supplier invoice</lang></strong>').appendTo(host);
            $('<small><lang class="lang_scan_on_this_device_check_each_new_sku_bef">Scan on this device. Check each new SKU before importing. Receive stock separately.</lang></small>').appendTo(host);
            const status=$('<div role="status">Reading printed lines…</div>').appendTo(host);
            let source='',scanError='';
            try{source=(await card.data('scanPage')(1))?.text||'';}
            catch(error){scanError=error.message;}
            if(revision!==turn||!host[0].isConnected||!access.cloud)return;
            if(source)$('<pre tabindex="0" aria-label="Scanned invoice" data-t-aria-label="lang_scanned_invoice">').text(source).appendTo(host);
            const rows=$('<div>').appendTo(host);
            const controls=$('<div>').appendTo(host);
            const add=$('<button type="button">').text(i18n.t('lang_add_product', 'Add product')).appendTo(controls);
            const back=$('<button type="button">').text(i18n.t('lang_cancel_title', 'Cancel')).appendTo(controls);
            const check=$('<button type="button" class="invoice-review">').text(i18n.t('lang_review_products', 'Review products')).appendTo(controls);
            const result=$('<div>').appendTo(host);
            const active=()=>host[0].isConnected&&revision===turn;
            const refresh=()=>{
                check.prop('disabled',!rows.children().length);
                add.prop('disabled',rows.children().length>=100);
            };
            function product(values={}){
                const row=$('<section class="invoice-product">').appendTo(rows);
                const title=$('<div>').appendTo(row);
                $('<strong>').text(values.qty?'Invoice quantity · '+values.qty:'New product').appendTo(title);
                $('<button type="button">').text(i18n.t('lang_remove', 'Remove')).appendTo(title).on('click',()=>{
                    const neighbor=row.next().length?row.next():row.prev();
                    row.remove();refresh();
                    (neighbor.length?neighbor.find('input').first():add).trigger('focus');
                });
                function input(name,label,value='',numeric=false){
                    const box=$('<label>').text(label).appendTo(row);
                    const field=$('<input maxlength="120" autocomplete="off">').attr('name',name).val(value).appendTo(box);
                    if(numeric)field.attr({inputmode:'decimal',pattern:'[0-9]{1,9}([.][0-9]{1,4})?'});
                    if(name!=='supplier_name')field.prop('required',true);
                    return field;
                }
                input('itemid','SKU',values.sku);
                input('name','Product',values.name);
                input('company_price','Unit cost',values.cost,true);
                input('selling_price','Selling price','',true);
                input('mrp_price','MRP','',true);
                input('unit','Unit','qty');
                input('category_name','Category');
                input('supplier_name','Supplier (optional)');
                input('tax','Tax %','',true);
                $('<select name="tax_type" required><option value="">Choose…</option><option value="inclusive" data-t="lang_inclusive">Inclusive</option><option value="exclusive" data-t="lang_exclusive">Exclusive</option></select>')
                    .appendTo($('<label><lang class="lang_tax_treatment">Tax treatment</lang></label>').appendTo(row));
                refresh();
                return row;
            }
            const {products,issues}=invoiceSuggestions(source);
            products.forEach(product);
            if(!products.length)product();
            if(issues.length){
                const review=$('<section class="invoice-issues" aria-label="Lines needing review" data-t-aria-label="lang_lines_needing_review">').insertBefore(rows);
                $('<strong>').text(i18n.t('lang_check_these_lines_before_importing', 'Check these lines before importing')).appendTo(review);
                $('<small>').text(i18n.t('lang_these_lines_were_left_out_use_add_product', 'These lines were left out. Use Add product for any missing items.')).appendTo(review);
                const list=$('<ol tabindex="0" aria-label="Skipped invoice lines" data-t-aria-label="lang_skipped_invoice_lines">').appendTo(review);
                for(const item of issues){
                    const li=$('<li>').appendTo(list);
                    $('<b>').text('Line '+item.line+' · '+item.reason).appendTo(li);
                    $('<span>').text(item.raw).appendTo(li);
                }
            }
            if(products.length||issues.length)status.text(products.length+' suggested · '+(issues.length?issues.length+' to review':'Check against the scan before importing.'));
            else status.text(scanError||'No reliable rows found. Enter products manually or try a clearer photo.');
            add.on('click',()=>product().find('input').first().trigger('focus'));
            back.on('click',()=>{host.remove();card.removeClass('invoice-active');launch.show().trigger('focus');});
            check.on('click',async()=>{
                if(!active()||check.prop('disabled'))return;
                const fields=rows.find('input,select');
                for(const field of fields)if(!field.reportValidity())return;
                const products=rows.children().toArray().map(row=>Object.fromEntries(
                    Array.from(row.querySelectorAll('input,select'),field=>[field.name,field.value.trim()])));
                fields.add(controls.find('button')).add(rows.find('button')).prop('disabled',true);
                result.empty().text('Checking the outlet catalog…');
                const unlock=()=>{
                    fields.add(controls.find('button')).add(rows.find('button')).prop('disabled',false);
                    refresh();
                };
                try{
                    const preview=$('<div>');
                    result.empty().append(preview);
                    await reviewFile(revision,{extension:'invoice',products},preview,check);
                    if(!active())return;
                    controls.hide();
                    const edit=$('<button type="button">').text(i18n.t('lang_edit_products', 'Edit products')).insertBefore(preview.find('[data-pending-file]'));
                    feed.scrollTop(feed[0].scrollHeight);
                    edit.on('click',()=>{result.empty();controls.show();unlock();check.trigger('focus');});
                    preview.on('invoice-submit',()=>edit.prop('disabled',true));
                    preview.on('invoice-saved',()=>{
                        edit.remove();
                        rows.hide();
                        status.hide();
                        host.find('pre,small,.invoice-issues').hide();
                    });
                    preview.on('invoice-retry',()=>edit.prop('disabled',false));
                }catch(error){
                    if(active()){unlock();result.text(error.message);result[0].scrollIntoView({block:'nearest'});}
                }
            });
            const exceptions=host.find('.invoice-issues')[0];
            if(exceptions){
                exceptions.scrollIntoView({block:'center'});
                exceptions.querySelector('ol').focus({preventScroll:true});
            }else host[0].scrollIntoView({block:'start'});
        });
    }
    let fileSequence=0;
    function fileWorkspace(card,file){
        const prefix='assist-file-'+(++fileSequence);
        const tabs=$('<div class="assist-file-tabs" role="tablist">').attr('aria-label',file.name).appendTo(card);
        const views=[];
        function select(index,focus){
            views.forEach(({tab,page},i)=>{
                tab.attr({'aria-selected':i===index?'true':'false',tabindex:i===index?0:-1});
                page.prop('hidden',i!==index);
            });
            if(focus)views[index].tab.trigger('focus');
        }
        return (name,title)=>{
            const index=views.length,id=prefix+'-'+name;
            const tab=$('<button type="button" role="tab">').attr({id,'aria-controls':id+'-panel'}).append(title).appendTo(tabs);
            const page=$('<div role="tabpanel" class="assist-file-panel">').attr({id:id+'-panel','aria-labelledby':id}).appendTo(card);
            views.push({tab,page});
            tab.on('click',()=>select(index,true)).on('keydown',event=>{
                const step=getComputedStyle(tabs[0]).direction==='rtl'?-1:1;
                const dest={ArrowLeft:index-step,ArrowRight:index+step,Home:0,End:views.length-1}[event.key];
                if(typeof dest!=='number')return;
                event.preventDefault();
                event.stopPropagation();
                select((dest+views.length)%views.length,true);
            });
            if(name==='scan')card.data('showScanner',()=>select(index,false));
            select(0,false);
            return page;
        };
    }
    function documentScanner(card,file,revision,isPdf,view){
        const tools=view('scan','<lang class="lang_scan_printed_text">Scan printed text</lang>').addClass('assist-file-scanner');
        const page=isPdf?$('<input type="number" min="1" step="1" value="1" aria-label="Page to scan" data-t-aria-label="lang_page_to_scan">').appendTo($('<label><lang class="lang_pdf_page">PDF page </lang></label>').appendTo(tools)):null;
        const language=printedLanguage($('<label><lang class="lang_printed_language">Printed language </lang></label>').appendTo(tools));
        const scan=$('<button type="button">').text(i18n.t('lang_scan_on_this_device', 'Scan on this device')).appendTo(tools);
        const status=$('<small role="status">').appendTo(tools);
        let pending;
        async function recognize(number,lang){
            scan.prop('disabled',true);status.text('Starting local scan…');
            try{
                const ocr=await import(new URL('script/lazy/assist-local-ocr.mjs',document.baseURI).href);
                const text=await ocr.recognizeFile(file,number,lang,pct=>status.text('Reading '+pct+'%'));
                if(revision!==turn||!currentChatSession()||!access.cloud||!card[0].isConnected)return;
                if(!text.trim())throw Error('No text found. Check the printed language or try a clearer image.');
                const source=file.name+(isPdf?' · page '+number:'');
                const result={source,text,page:isPdf?number:null,lang};
                card.data('scanResult',result);
                status.text('Ready for questions about '+source+'.');
                return result;
            }catch(error){if(revision===turn&&currentChatSession())status.text(error.message);throw error;}
            finally{scan.prop('disabled',false);}
        }
        async function readScan(number){
            const lang=language.val();
            if(!Number.isInteger(number)||number<1)throw Error('Enter a page number starting at 1.');
            if(pending)await pending;
            if(revision!==turn||!currentChatSession()||!access.cloud||!card[0].isConnected)return;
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
                if(result&&revision===turn&&currentChatSession())line(fileAnswer(result.text,'summarize it',result.source),false,true);
            }catch(error){if(revision===turn&&currentChatSession())status.text(error.message);}
        });
        return tools;
    }
    function expenseFields(view){
        const stats=view?.stats, row=view?.rows?.[0];
        const match=/^([A-Z]{3}) (\d+(?:\.\d{1,4})?)$/.exec(stats?.[1]?.[1]);
        if(view?.version!==1 || view.layout!=='visitHistory' || !/^Money out · .+/.test(view.title) ||
           !Array.isArray(stats) || stats.length!==2 || stats[0]?.[0]!=='Expense' || stats[1]?.[0]!=='Amount' ||
           typeof stats[0][1]!=='string' || !stats[0][1].trim() || !match || !(Number(match[2])>0) ||
           !Array.isArray(view.rows) || view.rows.length!==1 || !/^\d{4}-\d{2}-\d{2}$/.test(row?.[0]) ||
           row[1]!=='Cash Book' || typeof view.note!=='string')return;
        return {category:stats[0][1],currency:match[1],amount:match[2],day:row[0]};
    }
    function expenseCard(r,revision,previous){
        const view=r.presentation, fields=expenseFields(view);
        if(!fields || !/^[a-f\d]{24}$/.test(r.expense_review)){
            line('The expense preview is incomplete. Request a new review.');
            return;
        }
        const card=$('<section class="assist-expense-card" aria-label="Cash Book expense" data-t-aria-label="lang_cash_book_expense">').appendTo(feed);
        $('<strong>').text(view.title).appendTo(card);
        const state=$('<small>').text(fields.day+' · Cash Book · Awaiting approval').appendTo(card);
        const summary=$('<div class="assist-expense-summary">').appendTo(card);
        $('<span>').text(fields.category).appendTo(summary);
        $('<strong>').text(fields.currency+' '+fields.amount).appendTo(summary);
        if(previous){
            card.insertBefore(previous.card);
            previous.card.remove();
            $('<small>').text('Changed from '+previous.category+' · '+previous.currency+' '+previous.amount).appendTo(card);
        }
        const note=$('<small>').text(view.note).appendTo(card);
        const controls=$('<div class="assist-record-actions assist-expense-review">').appendTo(card);
        function edit(){
            const editor=$('<div class="assist-expense-editor">').insertBefore(controls);
            controls.hide();
            const field=(title,value)=>{
                const label=$('<label>').text(title).appendTo(editor);
                return $('<input type="text" autocomplete="off">').val(value).appendTo(label);
            };
            const category=field('Category',fields.category).attr('maxlength',80);
            const amount=field('Amount · '+fields.currency,fields.amount).attr({inputmode:'decimal',maxlength:15});
            const error=$('<small role="alert">').appendTo(editor);
            const actions=$('<div class="assist-record-actions">').appendTo(editor);
            const review=approvalButton(actions,'Review changes',revision,async button=>{
                const text=amount.val().trim(), name=category.val().trim();
                error.empty();
                const digits=fields.amount.split('.')[1]?.length||0;
                const restore=message=>{
                    error.text(message);
                    editor.find('input,button').prop('disabled',false);
                    button.attr('data-pending-change','');
                    refreshApprovalButtons();
                    revealReceiptAction(button[0]);
                };
                if(!name || !/^\d+(?:\.\d+)?$/.test(text) || Number(text)<=0 || (text.split('.')[1]?.length||0)>digits)
                    return restore('Enter a category and a positive amount with up to '+digits+' decimal places.');
                editor.find('input,button').prop('disabled',true);
                try{
                    const saved=await request('expenses/decision',{review:r.expense_review,decision:'revise',
                        preview:view,category:name,amount:text});
                    if(revision!==turn)return;
                    const next=expenseFields(saved?.presentation);
                    if(!next || saved.review!==r.expense_review || saved.expense_review===saved.review ||
                       !/^[a-f\d]{24}$/.test(saved.expense_review) || saved.presentation.title!==view.title ||
                       next.day!==fields.day || next.category!==name || next.currency!==fields.currency ||
                       next.amount!==Number(text).toFixed(digits))throw Error('Invalid replacement');
                    const approve=expenseCard({expense_review:saved.expense_review,presentation:saved.presentation},revision,{card,...fields});
                    approve[0].focus({preventScroll:true});
                    const panel=approve.closest('.assist-expense-card')[0];
                    feed[0].scrollTop+=panel.getBoundingClientRect().top-feed[0].getBoundingClientRect().top-8;
                    revealReceiptAction(approve[0]);
                }catch(e){
                    if(revision!==turn)return;
                    if(e.status===400)return restore(e.message);
                    controls.remove();
                    editor.remove();
                    state.text(i18n.t('lang_review_unavailable_check_cash_book_before', 'Review unavailable. Check Cash Book before starting again.'));
                    recordLink(card,'#/expenses','Open Cash Book');
                }
            });
            $('<button type="button">').text(i18n.t('lang_discard_edits', 'Discard edits')).appendTo(actions).on('click',()=>{
                editor.remove();controls.show();editButton.trigger('focus');
            });
            editor.on('keydown',e=>{
                if(e.key==='Enter' && e.target.tagName==='INPUT'){e.preventDefault();review.trigger('click');}
            });
            category.trigger('focus').trigger('select');
            revealReceiptAction(review[0]);
        }
        let uncertain=false;
        const decide=action=>async button=>{
            const decision=uncertain?'verify':action;
            controls.find('button').attr('aria-busy','true').prop('disabled',true);
            try{
                const saved=await request('expenses/decision',{review:r.expense_review,decision,
                    ...(decision!=='cancel'?{preview:r.presentation}:{})});
                if(revision!==turn)return;
                if(saved?.review!==r.expense_review || (decision==='cancel'
                    ?saved.cancelled!==true || saved.expense_id
                    :saved.cancelled || !/^[a-f\d]{24}$/i.test(saved.expense_id) || typeof saved.already!=='boolean' ||
                        saved.verified!==(decision==='verify') || (saved.verified && !saved.already)))
                    throw Error('Could not verify the expense decision. Check Cash Book before retrying.');
                controls.remove();note.remove();state.text(fields.day+' · Cash Book · '+(saved.cancelled?'Cancelled':'Recorded'));
                decisionResult(saved.cancelled?'Expense cancelled.':saved.already?'This expense is already in Cash Book.':'Expense recorded in Cash Book.',saved.cancelled);
                if(!saved.cancelled){
                    const link=recordLink($('<div class="assist-record-actions">').appendTo(feed),'#/expenses','Open Cash Book');
                    feed.scrollTop(feed[0].scrollHeight);
                    link[0].focus({preventScroll:true});
                }
            }catch(error){
                if(decision==='approve' && (!error.status || error.status>=500 || error.status===408)){
                    uncertain=true;
                    button.text(i18n.t('lang_check_posting', 'Check posting'));
                    button.siblings('button').remove();
                    recordLink(controls,'#/expenses','Open Cash Book');
                }
                throw error;
            }finally{controls.find('button').removeAttr('aria-busy');refreshApprovalButtons();}
        };
        const approve=approvalButton(controls,'Record expense',revision,decide('approve'));
        const editButton=approvalButton(controls,'Edit expense',revision,button=>{
            button.attr('data-pending-change','');
            refreshApprovalButtons();
            edit();
        });
        approvalButton(controls,'Cancel',revision,decide('cancel'));
        return approve;
    }
    // Keep translated labels separate from the signed method and amount.
    const invoiceLabels={
        "Replaced":["बदली गई","மாற்றப்பட்டது"],
        "A newer review replaced this one. No payment submitted.":["इसकी जगह नई समीक्षा आई है। भुगतान नहीं भेजा गया।","இதற்குப் பதிலாகப் புதிய பரிசீலனை வந்துள்ளது. பணம் அனுப்பப்படவில்லை."],
        "Payment method":["भुगतान का तरीका","முறை"],
        "Cash":["नकद","ரொக்கம்"],
        "Card":["कार्ड","கார்டு"],
        "UPI":["यूपीआई","யுபிஐ"],
        "Cheque":["चेक","காசோலை"],
        "Bank transfer":["बैंक ट्रांसफर","வங்கி பரிமாற்றம்"],
        "Invoice ":["इनवॉइस ","இன்வாய்ஸ் "],
        "Payment for invoice ":["इनवॉइस का भुगतान ","இன்வாய்ஸ் பணம் "],
        "Balance before":["पहले बकाया","முந்தைய பாக்கி"],
        "Payment amount":["भुगतान राशि","செலுத்தும் தொகை"],
        "Balance if paid":["बाद में बकाया","மீதித் தொகை"],
        "Amount received":["प्राप्त राशि","பெற்ற தொகை"],
        "Remaining balance":["शेष बकाया","மீதித் தொகை"],
        "View invoice":["इनवॉइस देखें","இன்வாய்ஸைப் பார்"],
        "Review":["समीक्षा","சரிபார்"],
        "Confirm only after you receive the payment.":["पैसे मिलने पर ही पुष्टि करें।","பணம் கிடைத்த பிறகே உறுதிசெய்யவும்."],
        "Confirm payment received":["भुगतान की पुष्टि करें","வரவை உறுதிசெய்"],
        "Cancel":["रद्द करें","ரத்துசெய்"],
        "Checking payment…":["भुगतान की जाँच…","சரிபார்க்கிறது…"],
        "Checking":["जाँच जारी","சரிபார்ப்பு"],
        "Waiting for the invoice receipt.":["रसीद की प्रतीक्षा है।","ரசீதுக்காகக் காத்திருக்கிறது."],
        "Paid":["भुगतान हुआ","செலுத்தியது"],
        "Part paid":["आंशिक भुगतान","பகுதி வரவு"],
        "Payment already recorded.":["भुगतान पहले ही दर्ज हो चुका है।","பணம் ஏற்கெனவே பதிவு செய்யப்பட்டது."],
        "Payment recorded.":["भुगतान दर्ज हुआ।","பணம் பதிவு செய்யப்பட்டது."],
        "Check invoice":["इनवॉइस जाँचें","இன்வாய்ஸைச் சரிபார்"],
        " Check the invoice before recording another payment.":[" अगला भुगतान दर्ज करने से पहले इनवॉइस जाँचें।"," அடுத்த வரவைப் பதிவு செய்யும் முன் இன்வாய்ஸைச் சரிபார்க்கவும்."],
        "Unverified":["पुष्टि बाकी","உறுதியாகவில்லை"],
        "Payment unverified. Retry sends the same payment request. Do not collect again.":["पुष्टि नहीं मिली। दोबारा जाँचने पर वही अनुरोध जाएगा। फिर से पैसे न लें।","வரவு உறுதியாகவில்லை. அதே கோரிக்கை மீண்டும் அனுப்பப்படும். மறுபடியும் பணம் வாங்க வேண்டாம்."],
        "Retry payment check":["फिर जाँचें","மீண்டும் சரிபார்"],
        "Cancelled":["रद्द हुआ","ரத்தானது"],
        "Payment review dismissed. No payment submitted.":["समीक्षा बंद हुई। भुगतान नहीं भेजा गया।","பரிசீலனை ரத்தானது. பண வரவு அனுப்பப்படவில்லை."],
        "Check the outlet and request a new invoice payment review.":["शाखा जाँचें और भुगतान की फिर से समीक्षा करें।","கிளையைச் சரிபார்த்து மீண்டும் பண வரவைப் பரிசீலிக்கவும்."],
        "Return to the original outlet to check this payment.":["यह भुगतान जाँचने के लिए मूल शाखा पर लौटें।","இந்த வரவைச் சரிபார்க்க முதலில் தேர்ந்தெடுத்த கிளைக்குத் திரும்பவும்."]
    };
    function invoiceLabel(language,key){
        const index=language==='hi'?0:language==='ta'?1:-1;
        return invoiceLabels[key]?.[index] ?? key;
    }
    function invoicePaymentCard(reply,revision){
        const language=reply.invoice_payment_language;
        const translated=language==='hi'||language==='ta';
        const label=(key,fallback)=>translated?invoiceLabel(language,key):fallback?i18n.t(fallback,key):key;
        const c=reply.collection, outlet=()=>String(PosnicPro.local.get('branch_id_set'));
        // Format integer hundredths without losing the last digit on large invoices.
        const money=n=>c.currency+' '+(BigInt(n)/100n)+'.'+String(n%100).padStart(2,'0');
        if(!c || !/^[a-f0-9]{24}$/i.test(c.request_id) || !/^[a-f0-9]{24}$/i.test(c.invoice_id) ||
            c.invoice_id!==reply.invoice_id || c.branch_id!==outlet() || !/^[A-Z]{3}$/.test(c.currency) ||
            !['Cash','Card','Cheque','UPI','Bank transfer'].includes(c.method) ||
            typeof c.number!=='string' || !c.number.trim() || !Number.isSafeInteger(c.amount) ||
            !Number.isSafeInteger(c.due) || c.amount<=0 || c.due<c.amount ||
            reply.presentation?.title!=='Invoice '+c.number ||
            JSON.stringify(reply.presentation.rows)!==JSON.stringify([[c.method,money(c.amount),money(c.due-c.amount)]])){
            line(label('Check the outlet and request a new invoice payment review.'));
            return;
        }
        // Only retire untouched proposals. A lost receipt must keep its
        // original request ID and retry control, even after a new question.
        feed.children('.assist-collection[data-state="review"]').each(function(){
            const previous=$(this);
            if(previous.data('invoiceId')!==c.invoice_id)return;
            const previousLabel=key=>invoiceLabel(previous.attr('lang'),key);
            previous.attr('data-state','replaced');
            previous.find('.assist-record-actions').remove();
            previous.find('.assist-collection-title span').text(previousLabel('Replaced'));
            previous.find('[role=status]').text(previousLabel('A newer review replaced this one. No payment submitted.'));
        });
        const card=$('<section class="assist-collection">').attr('lang',translated?language:'en').attr('aria-label',label('Payment for invoice ')+c.number).appendTo(feed);
        card.data('invoiceId',c.invoice_id);
        const heading=$('<div class="assist-collection-title">').appendTo(card);
        $('<strong>').text(label('Invoice ')+c.number).appendTo(heading);
        const badge=$('<span>').appendTo(heading);
        const amounts=$('<dl>').appendTo(card);
        const field=(name,value)=>{
            const pair=$('<div>').appendTo(amounts);
            $('<dt>').text(name).appendTo(pair);
            $('<dd>').text(value).appendTo(pair);
        };
        field(label('Payment method'),label(c.method));
        field(label('Balance before'),money(c.due));
        field(label('Payment amount'),money(c.amount));
        field(label('Balance if paid'),money(c.due-c.amount));
        const status=$('<p role="status" aria-atomic="true" tabindex="-1">').appendTo(card);
        const controls=$('<div class="assist-record-actions">').appendTo(card);
        const show=(state,label,message)=>{
            card.attr('data-state',state);
            badge.text(label);
            status.text(message);
        };
        const done=(state,badgeText,message,link)=>{
            controls.empty();
            if(state==='saved'){
                amounts.find('dt').eq(2).text(label('Amount received','lang_amount_received'));
                amounts.find('dt').eq(3).text(label('Remaining balance','lang_captain_remaining_balance'));
            }
            show(state,badgeText,message);
            const target=link?recordLink(controls,'#/invoices/'+c.invoice_id,label('View invoice')):status;
            target[0].focus({preventScroll:true});
            target[0].scrollIntoView({block:'nearest',behavior:'instant'});
        };
        show('review',label('Review'),label('Confirm only after you receive the payment.'));
        const confirm=approvalButton(controls,label('Confirm payment received'),revision,async button=>{
            if(c.branch_id!==outlet())throw new Error(label('Return to the original outlet to check this payment.'));
            cancel.remove();
            button.text(label('Checking payment…'));
            show('checking',label('Checking'),label('Waiting for the invoice receipt.'));
            try{
                const saved=await request('invoices/payment',{token:reply.invoice_payment_review,collection:c});
                if(revision!==turn || outlet()!==c.branch_id)return;
                const receipt=saved?.payment_receipt;
                if(receipt?.request_id!==c.request_id || receipt.invoice_id!==c.invoice_id ||
                    receipt.branch_id!==c.branch_id || saved.amount!==c.amount/100 ||
                    saved.balance!==(c.due-c.amount)/100)throw Error('Unverified payment');
                done('saved',saved.balance===0?label('Paid'):label('Part paid'),saved.already?label('Payment already recorded.'):label('Payment recorded.'),true);
            }catch(error){
                if(revision!==turn || outlet()!==c.branch_id)return;
                if([400,403,409].includes(error.status)){
                    done('blocked',label('Check invoice'),error.message+label(' Check the invoice before recording another payment.'),error.status!==403);
                    return;
                }
                show('retry',label('Unverified'),label('Payment unverified. Retry sends the same payment request. Do not collect again.'));
                button.text(label('Retry payment check','lang_retry_payment_check')).attr('data-pending-change','');
                refreshApprovalButtons();
                button[0].focus({preventScroll:true});
                button[0].scrollIntoView({block:'nearest',behavior:'instant'});
            }
        });
        const cancel=$('<button type="button">').text(label('Cancel','lang_cancel_title')).appendTo(controls).on('click',()=>{
            if(revision!==turn || !confirm.is('[data-pending-change]'))return;
            done('cancelled',label('Cancelled'),label('Payment review dismissed. No payment submitted.'),false);
        });
    }

    const draftId=value=>typeof value==='string' && /^[a-f0-9]{24}$/.test(value);
    const draftText=value=>typeof value==='string' && !!value.trim();
    const orderCount=n=>Number.isSafeInteger(n) && n>0 && n<=1000;
    function savedOrders(rows,count){
        return orderCount(count) && Array.isArray(rows) && rows.length===count &&
            rows.every(row=>draftId(row?.id) && draftText(row.po_id)) &&
            new Set(rows.map(row=>row.id)).size===count &&
            new Set(rows.map(row=>row.po_id.trim())).size===count;
    }
    function verifyDraftReply(saved,type,id,expected){
        const out=saved?.output;
        if(!draftId(id)||saved?.id!==id||saved.status!=='completed'||saved.type!==type||!out)return false;
        if(type==='purchase_order')return savedOrders(out.purchase_orders,expected);
        if(type==='sale_draft')return draftId(out.quotation?.id) && draftText(out.quotation.quote_id);
        if(type==='purchase_return')return draftId(expected) && out.purchase_id===expected && draftId(out.return_id);
        return type==='stock_count' && draftId(out.stock_count?.id) && Number.isSafeInteger(expected) &&
            expected>0 && out.stock_count.item_count===expected;
    }
    // A lost acknowledgement must never turn into a second approval.
    async function readConfirmedDraft(type,id,expected,scope,current){
        if(scope!==scopeRevision || !current() || !draftId(id))return null;
        const state=await request('actions/'+encodeURIComponent(id)).catch(()=>null);
        if(scope!==scopeRevision || !current() || state?.id!==id || state.type!==type ||
           state.status!=='completed' || state.remaining!==0 || state.resumable!==false ||
           !Array.isArray(state.saved) || state.expected!==state.saved.length ||
           state.expected!==(type==='purchase_order'?expected:1) ||
           !state.saved.every((row,i)=>row?.step===i))return null;
        const [row]=state.saved;
        const output=type==='purchase_order'?{purchase_orders:state.saved}:
            type==='sale_draft'?{quotation:row}:type==='stock_count'?{stock_count:row}:row;
        const result={id,type,status:'completed',output};
        return verifyDraftReply(result,type,id,expected)?result:null;
    }
    // Only the API's explicit pre-execution refusal can reopen approval.
    // A timeout or unknown response still needs status reconciliation.
    function retryDelay(error){
        return error.status===429 && error.code==='ASSIST_RATE_LIMIT' &&
            Number.isInteger(error.retrySeconds) && error.retrySeconds>0 && error.retrySeconds<=60
            ?error.retrySeconds:0;
    }
    function waitForApproval(button,seconds,active){
        const label=button.text(),ready=Date.now()+seconds*1000;
        button.addClass('assist-approval-paused');
        const message=$('<div class="assist-approval-wait" role="status" tabindex="-1">')
            .text(i18n.t('lang_request_limit_reached_no_changes_made_conf', 'Request limit reached. No changes made. Confirm again when the timer ends.')).insertAfter(button);
        if(document.activeElement===document.body)message.trigger('focus');
        requestAnimationFrame(()=>{
            if(active() && message[0].isConnected)message[0].scrollIntoView({block:'nearest',behavior:'instant'});
        });
        const tick=()=>{
            if(!active()||!button[0].isConnected){
                message.remove();
                button.text(label).prop('disabled',true);
                return;
            }
            const left=ready-Date.now();
            if(left>0){
                button.text('Retry in '+Math.ceil(left/1000)+'s');
                setTimeout(tick,Math.min(left,1000));
                return;
            }
            const focused=document.activeElement===message[0];
            message.remove();
            button.removeClass('assist-approval-paused').text(label).attr('data-pending-change','');
            refreshApprovalButtons();
            if(focused&&!button.prop('disabled'))button.trigger('focus');
        };
        tick();
    }
    async function confirmReviewed(button,token,type,id,expected,current,complete){
        if(!draftEnvelope(token,type,id))
            throw Error('The review is incomplete or belongs to another outlet. Request a new review.');
        const scope=scopeRevision,operator=access.reviewOperator,outlet=String(branch);
        const active=()=>scope===scopeRevision && current() && access.reviewOperator===operator &&
            String(PosnicPro.local.get('branch_id_set'))===outlet;
        const check=()=>readConfirmedDraft(type,id,expected,scope,active);
        let saved,denied=false;
        try{
            saved=await request('actions/confirm',{token});
        }catch(error){
            const delay=retryDelay(error);
            if(delay){
                if(active() && button[0].isConnected){
                    waitForApproval(button,delay,active);
                    return 'rate-limited';
                }
                return;
            }
            denied=[401,403].includes(error.status);
            if(!denied)saved=await check();
        }
        if(!active() || !button[0].isConnected)return;
        if(verifyDraftReply(saved,type,id,expected))return complete(saved);
        uncertainDraft(button,type,denied?null:{check,active,complete});
    }
    function uncertainDraft(button,type,recovery){
        const pages={sale_draft:['#/quotes','Quotations'],purchase_order:['#/purchaseorders','Purchase Orders'],
            purchase_return:['#/receivings','Purchases'],stock_count:['#/inventorycounts','Stock Counts']};
        const [href,title]=pages[type];
        const box=$('<div class="assist-draft-warning" role="alert" tabindex="-1">').insertAfter(button);
        button.remove();
        const heading=$('<strong>').text(i18n.t('lang_save_not_verified', 'Save not verified')).appendTo(box);
        const message=$('<div>').text('Check '+title+' before trying again. The record may already exist.').appendTo(box);
        function focusWarning(){
            // A warning can exceed the entire transcript at high zoom.
            // Focus its heading so both the status and focus ring stay visible.
            if(box[0].offsetHeight>feed[0].clientHeight){
                heading.attr('tabindex','-1').trigger('focus');
                heading[0].scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
            }else box.trigger('focus');
        }
        const actions=$('<div class="assist-record-actions">').appendTo(box);
        if(recovery){
            const label=i18n.t('lang_check_status','Check status');
            message.text(i18n.t('lang_the_record_may_already_exist_checking_its', 'The record may already exist. Checking its status will not submit it again.'));
            const check=$('<button type="button" class="assist-inline-action" data-check-draft>').text(label).appendTo(actions);
            check.on('click',async()=>{
                if(check.attr('aria-disabled')==='true')return;
                if(!recovery.active()){
                    message.text('This review is no longer active. Check '+title+' for the saved record.');
                    check.remove();
                    focusWarning();
                    return;
                }
                check.attr({'aria-disabled':'true','aria-busy':'true'}).text(i18n.t('lang_checking_status','Checking status…'));
                const result=await recovery.check();
                if(!box[0].isConnected)return;
                const focused=document.activeElement===check[0];
                if(!result || !recovery.active()){
                    check.removeAttr('aria-disabled aria-busy').text(label);
                    message.text('Still unable to verify the save. Check '+title+' before creating another record.');
                    return;
                }
                const existing=new Set(feed.find('a[href]'));
                box.remove();
                recovery.complete(result);
                if(focused && document.activeElement===document.body && feed.is(':visible')){
                    const link=feed.find('a[href]:visible').toArray().find(node=>!existing.has(node));
                    (link || input[0]).focus();
                }
            });
        }
        recordLink(actions,href,'Open '+title);
        focusWarning();
    }
    function adjustmentCard(reply,revision){
        const id=reply.stock_review,s=reply.stock_snapshot;
        const label={damage:'Damage',loss:'Loss',count:'Physical count'}[s?.mode];
        const active=()=>s?.branch===String(PosnicPro.local.get('branch_id_set'));
        const view=reply.presentation;
        if(reply.intent!=='physical_stock'||typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)||
           typeof reply.manager!=='boolean'||s?.version!==1||!active()||typeof label!=='string'||
           ![s.itemId,s.branch].every(v=>typeof v==='string'&&/^[a-f0-9]{24}$/.test(v))||
           ![s.name,s.sku,s.unit,s.outlet].every(draftText)||
           ![s.quantity,s.before,s.after].every(Number.isSafeInteger)||s.after<0||s.quantity>999999999||
           (s.mode==='count'?s.after!==s.quantity:s.quantity<=0||s.before-s.quantity!==s.after)||
           view?.version!==1||view.title!==label+' · '+s.outlet||
           JSON.stringify(view.rows)!==JSON.stringify([[s.name+' · '+s.sku,s.before/1000,(s.after-s.before)/1000,s.after/1000]])){
            line('The adjustment could not be verified. Request a new stock review.');
            return;
        }
        const card=$('<section class="assist-business-report assist-transfer assist-adjustment" aria-label="Stock adjustment" data-t-aria-label="lang_stock_adjust_title">').appendTo(feed);
        const heading=$('<strong>').text(label+' · '+s.outlet).appendTo(card);
        $('<div>').text(s.name+' · '+s.sku).appendTo(card);
        const action=$('<b>').text((s.mode==='count'?'Counted ':'Remove ')+s.quantity/1000+' '+s.unit).appendTo(card);
        const balances=$('<div class="assist-transfer-legs">').appendTo(card);
        const delta=(s.after-s.before)/1000;
        for(const [key,value] of [['On hand',s.before/1000],['Change',(delta>0?'+':'')+delta],['After',s.after/1000]]){
            const row=$('<div>').appendTo(balances);
            $('<strong>').text(key).appendTo(row);
            $('<span>').text(value+' '+s.unit).appendTo(row);
        }
        const status=$('<div role="status" tabindex="-1">').text(reply.manager?'A manager must approve this in Stock Counts.':
            'Review expires in 10 minutes. Stock has not changed.').appendTo(card);
        const controls=$('<div class="assist-record-actions">').appendTo(card);
        const openCounts=()=>recordLink(controls,'#/inventorycounts','Open Stock Counts');
        function stop(title,message,check=false){
            controls.empty();
            action.remove();
            balances.remove();
            heading.text(label+' · '+title);
            if(check)openCounts();
            status.text(message).trigger('focus');
        }
        async function decide(choice){
            if(!active())return stop('Outlet changed','Request a new preview from the original outlet.');
            controls.empty();
            const cancel=choice==='cancel';
            status.text(cancel?'Cancelling…':'Checking the stock log…');
            try{
                const result=await request('physical-stock/'+id+'/'+choice,cancel?{}:{stock_snapshot:s});
                if(revision!==turn)return;
                if(!active()||result?.reference!==id)throw Object.assign(Error(),{status:409});
                if(result.state==='cancelled'&&!result.stock_snapshot)
                    return stop('Cancelled','This adjustment was cancelled.');
                if(cancel||result.state!=='complete'||!Object.keys(s).every(k=>result.stock_snapshot?.[k]===s[k]))throw Object.assign(Error(),{status:409});
                heading.text(label+' recorded · '+s.outlet);
                action.remove();
                balances.find('strong').first().text(i18n.t('lang_before', 'Before'));
                status.text('Stock log verified. Reference '+id).trigger('focus');
                openCounts();
            }catch(error){
                if(revision!==turn)return;
                if(!cancel&&active()&&(!error.status||error.status>=500)){
                    action.hide();balances.hide();
                    status.text(i18n.t('lang_adjustment_unverified_retry_this_same_revi', 'Adjustment unverified. Retry this same review to check the stock log.')).trigger('focus');
                    approvalButton(controls,'Retry adjustment',revision,()=>{
                        action.show();balances.show();
                        return decide('confirm');
                    });
                    openCounts();
                }else stop('Status unverified','Check Stock Counts before starting another adjustment.',true);
            }
        }
        if(reply.manager)openCounts();
        else approvalButton(controls,'Confirm adjustment',revision,()=>decide('confirm')).addClass('assist-transfer-confirm');
        approvalButton(controls,'Cancel',revision,()=>decide('cancel'));
        feed.scrollTop(feed[0].scrollHeight);
    }
    function stockTransferCard(reply,revision){
        const id=reply.transfer_review, snapshot=reply.transfer_snapshot, plan=snapshot?.plan;
        const validId=v=>typeof v==='string' && /^[a-f0-9]{24}$/.test(v);
        const leg=p=>validId(p?.branch) && validId(p.item) && draftText(p.outlet) &&
            [p.before,p.after].every(n=>Number.isSafeInteger(n) && n>=0);
        const active=()=>plan?.source?.branch===String(PosnicPro.local.get('branch_id_set'));
        const view=reply.presentation;
        if(reply.intent!=='stock_transfer' || !validId(id) || snapshot?.version!==1 ||
            !leg(plan?.source) || !leg(plan.destination) || !active() ||
            plan.source.branch===plan.destination.branch || plan.source.item===plan.destination.item ||
            ![plan.name,plan.sku,plan.unit].every(draftText) ||
            !Number.isSafeInteger(plan.quantity) || plan.quantity<=0 ||
            plan.source.before-plan.source.after!==plan.quantity ||
            plan.destination.after-plan.destination.before!==plan.quantity ||
            view?.version!==1 || view.title!==plan.name+' · '+plan.sku ||
            JSON.stringify(view.rows)!==JSON.stringify([plan.source,plan.destination].map(p=>
                [p.outlet,String(p.before),(p.after>p.before?'+':'')+(p.after-p.before),String(p.after)]))){
            line('Could not verify the stock transfer. Request a new preview from the sending outlet.');
            return;
        }
        const card=$('<section class="assist-business-report assist-transfer" aria-label="Stock transfer" data-t-aria-label="lang_stock_transfer">').appendTo(feed);
        const heading=$('<strong>').text(i18n.t('lang_review_stock_transfer', 'Review stock transfer')).appendTo(card);
        $('<div>').text(plan.name+' · '+plan.sku).appendTo(card);
        $('<b>').text(plan.quantity+' '+plan.unit).appendTo(card);
        const rows=$('<div class="assist-transfer-legs">').appendTo(card);
        for(const [label,p] of [['From',plan.source],['To',plan.destination]]){
            const row=$('<div>').appendTo(rows);
            $('<small>').text(label).appendTo(row);
            $('<strong>').text(p.outlet).appendTo(row);
            $('<span>').text(p.before+' → '+p.after).attr('aria-label','Before '+p.before+', after '+p.after).appendTo(row);
        }
        const status=$('<div role="status" tabindex="-1">').text(i18n.t('lang_stock_stays_unchanged_until_you_confirm_re', 'Stock stays unchanged until you confirm. Review expires after 10 minutes.')).appendTo(card);
        const controls=$('<div class="assist-record-actions">').appendTo(card);
        const finish=(title,message,recorded=false)=>{
            controls.remove();
            if(!recorded)card.children().not(heading).not(status).remove();
            heading.text(title);
            status.text(message).trigger('focus');
        };
        async function decide(action){
            if(!active())return finish('Outlet changed','Request a new preview from the sending outlet.');
            controls.find('button').removeAttr('data-pending-change').prop('disabled',true);
            const cancel=action==='cancel';
            status.text(cancel?'Cancelling…':'Checking both outlets…');
            try{
                const result=await request('transfers/'+id+'/'+action,cancel?{}:{transfer_snapshot:snapshot});
                if(revision!==turn)return;
                if(!active() || result?.reference!==id || result.cancelled!==cancel)throw Error();
                if(cancel){
                    if(result.plan!=null || result.replay!=null)throw Error();
                    return finish('Transfer cancelled','No stock moved.');
                }
                const saved=result.plan;
                if(typeof result.replay!=='boolean' ||
                    !['quantity','name','sku','unit'].every(k=>saved?.[k]===plan[k]) ||
                    !['source','destination'].every(side=>['branch','item','outlet','before','after']
                        .every(k=>saved[side]?.[k]===plan[side][k])))throw Error();
                finish(result.replay?'Transfer already recorded':'Transfer recorded',
                    (result.replay?'No additional stock moved. ':'')+'Reference '+id,true);
            }catch(error){
                if(revision!==turn)return;
                if(!active())return finish('Outlet changed','Request a new preview from the sending outlet.');
                if(error.status===403||error.status===409){
                    status.attr('data-error','true');
                    if(error.status===409&&error.code==='ASSIST_TRANSFER_CHANGED')
                        return finish('Recommendation changed',error.message);
                    const title=error.status===403?'Transfer access changed':'Transfer needs review';
                    return finish(title,error.message+' Check the stock log before retrying. Reference '+id);
                }
                finish('Transfer status unverified','Check the stock log before retrying. Reference '+id);
            }
        }
        approvalButton(controls,'Confirm transfer',revision,()=>decide('confirm')).addClass('assist-transfer-confirm');
        approvalButton(controls,'Cancel',revision,()=>decide('cancel'));
        feed.scrollTop(feed[0].scrollHeight);
    }
    function supplierReturnReview(r){
        const signed=draftEnvelope(r.purchase_return_token,'purchase_return',r.purchase_action_id);
        const plan=signed?.payload,view=r.presentation;
        if(!draftId(plan?.id) || r.link!=='#/receivings/'+plan.id+'/return' ||
            !draftText(r.answer) || plan.review?.answer!==r.answer || !view ||
            JSON.stringify(plan.review.presentation)!==JSON.stringify(view) ||
            !Array.isArray(view.rows) || !Array.isArray(view.stats) || !Array.isArray(plan.lines) ||
            !plan.lines.length || view.rows.length!==plan.lines.length)return false;
        const {credits,digits,split}=plan.expected||{};
        if(!Number.isInteger(digits) || digits<0 || digits>4 || !Array.isArray(credits) ||
            credits.length!==plan.lines.length)return false;
        const amount=(text,minor)=>Number.isSafeInteger(minor) && minor>=0 &&
            typeof text==='string' && text===(minor/10**digits).toFixed(digits);
        if(!plan.lines.every((line,i)=>{
            const row=view.rows[i];
            return draftId(line?.item_id) && Array.isArray(row) && draftText(row[0]) &&
                Number.isFinite(line.return_quantity) && line.return_quantity>0 &&
                row[1]===line.return_quantity && amount(row[2],credits[i]);
        }))return false;
        const total=credits.reduce((sum,v)=>sum+v,0);
        if(!amount(view.stats[0]?.[1],total))return false;
        if(split===null)return view.stats.length===1;
        return view.stats.length===4 && amount(view.stats[1]?.[1],split?.applied) &&
            amount(view.stats[2]?.[1],split.excess) && split.applied+split.excess===total;
    }
    function draftControlValid(r){
        const fields=['sale_review','purchase_review','purchase_return_token'].filter(k=>Object.hasOwn(r,k));
        if(!fields.length)return true;
        if(fields.length!==1 || !draftText(r[fields[0]]) ||
            ['cash_review','proposal','expense_review','stock_review','transfer_review','invoice_review','invoice_payment_review',
                'setting_review','kitchen_review','receipt_print','refund_request','restaurant_enable'].some(k=>Object.hasOwn(r,k)))return false;
        if(r.sale_review)return r.intent==='sale_draft_action' &&
            reviewBound({...r.quotation_review,token:r.sale_review},'sale_draft',r.quotation_draft_id);
        if(!draftId(r.purchase_action_id))return false;
        if(r.purchase_review){
            const signed=draftEnvelope(r.purchase_review,'purchase_order',r.purchase_action_id);
            return r.intent==='purchase_line' && !r.action && !signed?.resume_steps &&
                validPurchaseOrders(signed?.payload?.orders,r.purchase_order_count);
        }
        return r.intent==='purchase_return_review' && supplierReturnReview(r);
    }
    // Dismiss only an unsubmitted preview. Once saving starts the server may
    // already have persisted it, so leave recovery to the status controls.
    function dismissibleDraft(save,revision,id,type,token){
        const dismiss=$('<button type="button" class="assist-dismiss-draft">')
            .text(i18n.t('lang_cancel_title','Cancel')).insertAfter(save);
        save.on('click',()=>{if(!save.is('[data-pending-change]'))dismiss.remove();});
        dismiss.on('click',async()=>{
            if(revision!==turn || !save.is('[data-pending-change]') || !save[0].isConnected)return;
            const scope=scopeRevision;
            const host=save.parent();
            save.remove();
            dismiss.prop('disabled',true).text('Cancelling…');
            const path='actions/'+id;
            const active=()=>scope===scopeRevision && revision===turn && dismiss[0].isConnected;
            const cancelled=data=>data?.id===id && data.type===type && data.status==='cancelled';
            let result=await request(path+'/cancel',{token}).catch(()=>null);
            if(!active())return;
            if(!cancelled(result))result=await request(path).catch(()=>null);
            if(!active())return;
            host.remove();
            const verified=cancelled(result) && (!Object.hasOwn(result,'saved') ||
                (Array.isArray(result.saved) && !result.saved.length && result.resumable===false));
            const status=verified ? decisionResult('Review cancelled. No save requested.',true) :
                line('Cancellation not verified. Check action history before starting another request.').attr('role','alert');
            status.attr('tabindex','-1').trigger('focus');
        });
    }
    function approvalButton(host,label,revision,submit){
        const button=$('<button type="button" data-pending-change>').text(label).appendTo(host);
        refreshApprovalButtons();
        button.on('click',async function(){
            if(this.disabled||revision!==turn||changingAccess||!access.cloud||access.mode==='read')return;
            this.removeAttribute('data-pending-change');
            const focused=document.activeElement===this;
            const prior=feed.children('.assist-answer').last()[0];
            this.disabled=true;
            try{await submit(button);}
            catch(error){
                if(revision!==turn||!this.isConnected)return;
                line(error.message);
                this.setAttribute('data-pending-change','');refreshApprovalButtons();
            }finally{
                // Disabling the submitted control can leave keyboard users outside the dialog.
                if(focused && revision===turn && document.activeElement===document.body && feed.is(':visible')){
                    const answer=feed.children('.assist-answer').last()[0];
                    if(answer && answer!==prior)answer.setAttribute('tabindex','-1');
                    const record=answer?.matches('.assist-decision-result')
                        ? $(answer).next('.assist-record-actions,.assist-purchase-approval').find('a[href]')[0] : null;
                    const target=answer && answer!==prior ? (record || answer) : this.isConnected && !this.disabled ? this : input[0];
                    target.focus();
                }
            }
        });
        return button;
    }
    function budgetEditor(report,revision,pending){
        const {scope,presentation:view,budget_review:review}=report;
        const budget=scope?.budget,products=review?.products;
        if(revision!==turn || !access.cloud || access.mode==='read' || !budgetReportValid(report))return;
        const summary=pending.nextAll('.assist-business-report').first();
        if(!summary.length)return;
        const jump=$('<div class="assist-record-actions">').insertBefore(summary);
        const card=$('<section class="assist-budget" aria-label="Purchase quantities" data-t-aria-label="lang_purchase_quantities">').appendTo(feed);
        const money=cents=>budget.currency+' '+(BigInt(cents)/100n)+'.'+String(cents%100).padStart(2,'0');
        $('<strong>').text(budget.supplier || 'Adjust purchase quantities').appendTo(card);
        if(budget.supplier)card.attr('aria-label','Purchase quantities for '+budget.supplier);
        $('<small>').text('Whole units · Before tax and shipping · Set to zero to skip').appendTo(card);
        if(budget.lot)$('<small>').text('Per product · Minimum '+budget.lot.minimum+' · Multiples of '+budget.lot.multiple).appendTo(card);
        if(products.some((p,i)=>!p.supplier.trim() && view.rows[i][2]>0))
            $('<small>').text('The estimate includes items without a supplier. These are skipped below. Assign a supplier in Items and refresh the plan to include them.').appendTo(card);
        const list=$('<div class="assist-budget-lines">').appendTo(card);
        const fields=products.map((p,i)=>{
            const [name,need,buy,price]=view.rows[i];
            const row=$('<label>').appendTo(list);
            const info=$('<span>').text(name).appendTo(row);
            const enabled=Boolean(p.supplier.trim() && price!=='—');
            $('<small>').text(!enabled?'Check cost or supplier in Items':(budget.supplier?'':p.supplier+' · ')+price+' each · Need '+need).appendTo(info);
            const field=$('<input inputmode="numeric" autocomplete="off">').prop('disabled',!enabled)
                .val(enabled?buy:0).attr('aria-label','Order quantity for '+name).appendTo(row);
            const amount=$('<b class="assist-budget-amount">').appendTo(info);
            return {field,need,enabled,amount,unit:enabled?Number(price.replace('.','')):0};
        });
        const status=$('<div role="status">').appendTo(card);
        const alert=$('<div role="alert" class="assist-budget-error" hidden>').appendTo(card);
        const controls=$('<div class="assist-purchase-approval">').appendTo(card);
        let previous=null;
        function update(){
            let spend=0;
            const quantities=fields.map(({field,unit,need,enabled,amount})=>{
                const raw=field.val().trim(),n=Number(raw);
                const ok=/^\d+$/.test(raw) && allowedPurchaseQuantity(n,need,budget.lot) && (enabled || !n);
                field.attr('aria-invalid',String(!ok));
                amount.text(!enabled?'':!ok?'Check quantity':n?money(n*unit):'Skipped');
                if(ok)spend+=n*unit;
                return ok?n:null;
            });
            const problem=quantities.includes(null)?(budget.lot?'Use the minimum and pack size shown, or enter zero.':'Use whole quantities up to the amount needed.'):
                !spend?'Choose at least one product.':!Number.isSafeInteger(spend)?'Check order totals.':
                spend>budget.limit?'Over budget by '+money(spend-budget.limit):'';
            const over=!quantities.includes(null) && Number.isSafeInteger(spend) && spend>budget.limit;
            fit.prop('hidden',!previous && !over).text(previous?'Undo adjustment':'Fit to budget');
            hint.prop('hidden',!over && !previous).text(previous?
                'Quantities reduced to fit. Review each line before ordering.':
                'Keep complete lines in plan order, then use remaining funds for partial quantities. Skipped items stay at zero.');
            status.text(problem||money(spend)+' of '+money(budget.limit)+' · '+money(budget.limit-spend)+' left');
            status.toggleClass('assist-budget-error',!!problem);
            if(problem)button.attr('data-filtered-batch','');
            else button.removeAttr('data-filtered-batch');
            refreshApprovalButtons();
            return problem?null:quantities;
        }
        const button=approvalButton(controls,'Review orders',revision,async()=>{
            const quantities=update();
            if(!quantities || scope.branch_id!==String(branch))throw Error('Refresh the purchase plan.');
            const selection={version:1,snapshot:review.snapshot,limit:budget.limit,currency:budget.currency,fast:budget.fast,quantities,...(budget.lot?{lot:budget.lot}:{}),
                ...(budget.supplier?{supplier:budget.supplier}:{})};
            alert.empty().prop('hidden',true);
            const estimate=status.text();
            status.text('Rechecking stock, supplier costs and budget…');
            fit.prop('disabled',true);
            fields.forEach(({field})=>field.prop('disabled',true));
            const resume=()=>{
                status.text(estimate);
                fit.prop('disabled',false);
                fields.forEach(({field,enabled})=>field.prop('disabled',!enabled));
            };
            try{
                await reviewPurchases({source:'demand',lookback_days:scope.lookback_days,coverage_days:scope.coverage_days,
                    budget:selection,products,rows:view.rows},scope,revision,null,()=>{
                    resume();
                    button.attr('data-pending-change','');
                    update();
                    list.find('input:enabled').first().trigger('focus');
                });
                status.text(estimate);
            }catch(error){
                if(revision!==turn || !button[0].isConnected)return;
                resume();
                alert.text(error.message+' No order was saved. Check the quantities and select Review orders again. If this continues, request a fresh purchase plan.').prop('hidden',false);
                button.attr('data-pending-change','');
                update();
                alert[0].scrollIntoView({block:'nearest'});
            }
        });
        $('<button type="button">').text(i18n.t('lang_adjust_quantities', 'Adjust quantities')).appendTo(jump).on('click',()=>{
            const field=list.find('input:enabled').first();
            if(field.length)field.trigger('focus');
            card[0].scrollIntoView({block:'start'});
        });
        const hint=$('<small hidden>').insertBefore(controls);
        const fit=$('<button type="button" class="assist-budget-fit" hidden>').appendTo(controls).on('click',function(){
            if(revision!==turn || changingAccess || !access.cloud || access.mode==='read' || this.disabled)return;
            if(previous){
                fields.forEach(({field},i)=>field.val(previous[i]));
                previous=null;
            }else{
                previous=fields.map(({field})=>field.val());
                let left=budget.limit;
                // Preserve the report's priority order and never exceed a manually edited quantity.
                const chosen=fields.map(({unit},i)=>{
                    const cost=unit*Number(previous[i]);
                    if(cost>left)return 0;
                    left-=cost;
                    return Number(previous[i]);
                });
                fields.forEach(({field,unit},i)=>{
                    if(!chosen[i] && unit){
                        const {minimum,multiple}=budget.lot || {minimum:1,multiple:1};
                        chosen[i]=Math.min(Number(previous[i]),Math.floor(Math.floor(left/unit)/multiple)*multiple);
                        if(chosen[i]<minimum)chosen[i]=0;
                        left-=chosen[i]*unit;
                    }
                    field.val(chosen[i]);
                });
            }
            update();
            list.scrollTop(0);
        });
        list.on('input',()=>{previous=null;update();});
        update();
    }
    async function reviewPurchases(action,scope,revision,itemIds,revise){
        const draft=await request('actions/draft',{type:'purchase_order',payload:{
            ...(itemIds ? {item_ids:itemIds} : {}),
            ...(action.budget ? {budget:action.budget} : {}),
            source:action.source||'low_stock',schedule_id:action.schedule_id,lookback_days:action.lookback_days,coverage_days:action.coverage_days
        }});
        if(revision!==turn)return;
        if(!reviewBound(draft,'purchase_order',draft?.id) ||
            !validPurchaseOrders(draft.payload?.orders,draft.payload?.orders?.length))
            throw Error('Purchase amounts do not match. Review the order again.');
        let budgetLabel;
        if(action.budget){
            const {quantities,limit}=action.budget;
            const ids=new Map(action.products.map((p,i)=>[p.id,i]).filter(([,i])=>quantities[i]));
            let left=limit;
            if(!Array.isArray(draft.payload?.orders) || !draft.payload.orders.length || draft.payload.skipped_without_supplier?.length!==0)
                throw Error('Refresh the purchase plan and check suppliers.');
            for(const order of draft.payload.orders){
                if(!Array.isArray(order.items) || !order.items.length || !Array.isArray(order.line_totals_cents) ||
                    order.line_totals_cents.length!==order.items.length)throw Error('Check the supplier order.');
                const start=left;
                for(const [index,item] of order.items.entries()){
                    const i=ids.get(item.item_id);
                    const name=item.item_name+(item.barcode_id && item.barcode_id!==item.item_name?' · '+item.barcode_id:'')+(item.unit?' ('+item.unit+')':'');
                    const unit=Math.round(item.unit_cost*100);
                    if(i===undefined || name!==action.rows[i][0] || order.line_totals_cents[index]!==unit*item.qty_ordered ||
                        item.qty_ordered!==quantities[i] || order.supplier_name!==action.products[i].supplier ||
                        Number(action.rows[i][3])!==item.unit_cost || unit<=0 || unit/100!==item.unit_cost || !Number.isSafeInteger(unit*item.qty_ordered))
                        throw Error('The purchase review differs from your selection.');
                    ids.delete(item.item_id);
                    left-=unit*item.qty_ordered;
                }
                if(order.order_total_cents!==start-left)
                    throw Error('Check the supplier order total.');
            }
            if(ids.size || left<0)throw Error('Check the purchase budget and selected products.');
            budgetLabel='Drafts total · '+action.budget.currency+' '+((limit-left)/100).toFixed(2)+' of '+(limit/100).toFixed(2);
        }
        if(itemIds){
            const requested=new Set(itemIds);
            const lines=draft.payload.orders.flatMap(order=>order.items);
            if(!lines.length || lines.some(item=>!requested.delete(item.item_id)) ||
                requested.size!==draft.payload.skipped_without_supplier.length)
                throw new Error('Purchase review does not match the selected products. Refresh the stock report.');
        }
        const prior=feed.children().last();
        if(draft.payload.summary)line(draft.payload.summary);
        if(draft.payload.deferred?.length)businessReport({
            version:1,title:i18n.t('lang_deferred_products', 'Deferred products'),columns:['Item','Need','Reason'],rows:draft.payload.deferred,paginate:true
        },scope,true);
        renderSupplierOrders(draft.payload.orders,scope,i18n.t('lang_draft_for', 'Draft for '),'planning',draft.payload.review_currency);
        if(draft.payload.skipped_without_supplier.length){
            line('Supplier needed: '+draft.payload.skipped_without_supplier.join(', '));
        }
        if(draft.payload.planned_count<draft.payload.eligible_count){
            line('Reviewed '+draft.payload.planned_count+' of '+draft.payload.eligible_count+' suggested items.');
        }
        const controls=$('<div class="assist-purchase-approval">').appendTo(feed);
        if(budgetLabel)$('<strong>').css('flex-basis','100%').text(budgetLabel).appendTo(controls);
        const save=purchaseApproval(controls,{purchase_review:draft.token,purchase_action_id:draft.id,
            purchase_order_count:draft.payload.orders.length},revision);
        if(revise){
            const preview=prior.nextAll();
            const edit=$('<button type="button">').text(i18n.t('lang_change_selection', 'Change selection')).appendTo(controls).on('click',()=>{
                if(revision!==turn || !save.is('[data-pending-change]'))return;
                preview.remove();
                revise();
            });
            save.on('click',()=>{if(!save.is('[data-pending-change]'))edit.remove();});
        }
        feed.scrollTop(feed[0].scrollHeight);
    }
    $(document).on('click','[data-review-replenishment]',async function(){
        const outlet=this.dataset.outlet;
        if(!launcher.is(':visible') || !outlet || outlet!==String(branch))return;
        this.disabled=true;
        try{
            setOpen(true,this);
            const current=accessRevision,revision=turn;
            await openingAccess;
            if(current!==accessRevision || revision!==turn || !access.cloud)return;
            if(access.mode==='read')return line('Switch out of read-only mode to prepare purchase orders.');
            if(sending)return line('Wait for the current request to finish before reviewing orders.');
            line('Rechecking low stock and incoming orders for this outlet. Review quantities and existing drafts before saving.');
            if(!this.dataset.scheduleId)return line('Refresh schedules before reviewing these orders.');
            await reviewPurchases({source:'low_stock',schedule_id:this.dataset.scheduleId},{branch_id:outlet},revision);
        }catch(e){if(outlet===String(branch))line(e.message);}
        finally{this.disabled=false;}
    });
    // The client owns task states and labels. Only verified receipts advance the count.
    function taskTimeline(host,title,total){
        const card=$('<section class="assist-task">').attr('aria-label',title).appendTo(host);
        const heading=$('<div>').appendTo(card);
        $('<strong>').text(title).appendTo(heading);
        const count=$('<span>').appendTo(heading);
        const progress=$('<progress>').attr({max:total,'aria-label':title}).appendTo(card);
        const log=$('<ol aria-live="polite">').appendTo(card);
        let completed=0;
        return (message,n=completed)=>{
            if(!Number.isInteger(n) || n<completed || n>total)return;
            completed=n;
            const status=n+' of '+total+' saved';
            count.text(status);
            progress.val(n).attr('aria-valuetext',status);
            // Replace transient states when the request returns. Preserve verified milestones.
            log.children('[data-busy]').remove();
            if(log.children().last().text()!==message){
                const event=$('<li>').text(message).appendTo(log);
                if(message.endsWith('…'))event.attr('data-busy','');
            }
            card.toggleClass('is-complete',n===total);
        };
    }
    const workflowTypes={purchase_order:'Purchase order',purchase_return:'Supplier return',stock_count:'Stock count',sale_draft:'Quotation'};
    const workflowStates={cancelled:'Cancelled',pending:'Awaiting approval',expired:'Expired',executing:'In progress',needs_review:'Needs review',completed:'Completed'};
    function workflowPage(data){
        const page=data?.workflow_history;
        return data?.intent==='workflow_history' && page?.version===1 && page.branch_id===String(branch) &&
            Array.isArray(page.types) && page.types.length>0 && page.types.every(type=>Object.hasOwn(workflowTypes,type)) &&
            (page.filter==='' || page.types.includes(page.filter)) && typeof page.unfinished==='boolean' &&
            Array.isArray(page.entries) && page.entries.length<=5 &&
            page.entries.every((row,i)=>draftId(row?.id) && (!i || row.id<page.entries[i-1].id) &&
                page.types.includes(row.type) && Object.hasOwn(workflowStates,row.status) &&
                typeof row.created_at==='string' && Number.isFinite(Date.parse(row.created_at))) &&
            (page.next===null || (page.entries.length===5 && page.next===page.entries[4].id));
    }
    // Check that the displayed review matches the envelope sent back to POS.
    // Only the API verifies the signature, permissions and current record state.
    // Only the API authenticates the signature and authorises writes. The UI
    // must show the exact draft being submitted, including after a resume.
    function draftEnvelope(token,type,id){
        try{
            if(!draftId(id) || typeof token!=='string' || token.length>2097152 ||
                !/^[A-Za-z0-9_-]+[.][A-Za-z0-9_-]{43}$/.test(token))return null;
            const body=token.split('.')[0];
            const bytes=Uint8Array.from(atob(body.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
            const signed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
            if(signed.draft_id!==id || signed.type!==type || !draftId(access.reviewOperator) ||
                signed.user_id!==access.reviewOperator || signed.branch_id!==String(branch) ||
                String(PosnicPro.local.get('branch_id_set'))!==signed.branch_id ||
                !Number.isSafeInteger(signed.expires) || signed.expires<=Date.now())return null;
            return signed;
        }catch{return null;}
    }
    function reviewBound(review,type,id){
        const signed=draftEnvelope(review?.token,type,id);
        return !!signed && review.id===id && review.type===type &&
            signed.expires===Date.parse(review.expires_at) &&
            JSON.stringify(signed.payload)===JSON.stringify(review.payload);
    }
    function validPurchaseOrders(orders,count){
        return orderCount(count) && Array.isArray(orders) && orders.length===count &&
            orders.every(order=>draftText(order?.supplier_name) && Array.isArray(order.items) &&
                order.items.length>0 && order.items.length<=500 &&
                Array.isArray(order.line_totals_cents) && order.line_totals_cents.length===order.items.length &&
                Number.isSafeInteger(order.order_total_cents) &&
                order.items.every((item,i)=>draftId(item?.item_id) && draftText(item.item_name) &&
                    purchaseLineMatches(item,order.line_totals_cents[i])) &&
                order.line_totals_cents.reduce((a,b)=>a+b,0)===order.order_total_cents);
    }
    function renderSupplierOrders(orders,scope,prefix,phase,currency,source){
        const cards=[];
        for(const order of orders){
            const card=businessReport({
                version:1,layout:'stockPlanning',title:prefix+order.supplier_name,
                note:source?.day?order.supplier_name+' · Price recorded '+source.day+' before tax. Verify the cost before saving.':'',
                stats:[[currency?'Draft total · '+currency:'Draft total',purchaseReviewTotal(order)]],
                columns:['Item','Quantity','Unit cost','Line total'],
                rows:order.items.map((item,i)=>[
                    [item.item_name,item.barcode_id!==item.item_name && item.barcode_id].filter(Boolean).join(' · '),
                    [item.qty_ordered,item.unit].filter(Boolean).join(' '),
                    item.unit_cost.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:8}),
                    (order.line_totals_cents[i]/100).toFixed(2)])
            },{outlet:scope?.outlet},true);
            if(!card){
                cards.forEach(c=>c.remove());
                throw Error('Purchase amounts do not match. Review the order again.');
            }
            cards.push(card.addClass('assist-supplier-review').attr('data-review-phase',phase));
        }
    }
    function worksheetView(items){
        if(!Array.isArray(items) || !items.length || !items.every(p=>draftId(p?.item_id) &&
            draftText(p.item_name) && typeof p.barcode_id==='string' && typeof p.unit==='string' &&
            Number.isFinite(p.expected_quantity)))return null;
        return {version:1,title:i18n.t('lang_stock_count_worksheet','Stock count worksheet'),layout:'visitHistory',
            columns:['Product','SKU','Expected','Unit'],
            rows:items.map(p=>[p.item_name,p.barcode_id,p.expected_quantity,p.unit]),
            note:'Saving creates a worksheet. Stock levels stay unchanged.'};
    }
    function quotationView(payload){
        if(!draftText(payload?.customer_name) || !Array.isArray(payload.lines) || !payload.lines.length)return null;
        let sum=0,taxes=0;
        const rows=[];
        for(const item of payload.lines){
            if(!draftId(item?.item_id) || !draftText(item.item_name) || !Number.isFinite(item.qty) || item.qty<=0 ||
                !Number.isFinite(item.unit_price) || item.unit_price<0 || !Number.isFinite(item.tax_value) ||
                item.tax_value<0 || item.tax_value>100 || typeof item.tax_type!=='string')return null;
            const gross=Math.round(item.qty*item.unit_price*100)/100;
            const exclusive=/^ex/i.test(item.tax_type);
            const tax=Math.round((exclusive?gross*item.tax_value/100:gross-gross/(1+item.tax_value/100))*100);
            const amount=Math.round(gross*100)+(exclusive?tax:0);
            taxes+=tax;sum+=amount;
            const price=item.unit_price.toFixed(2);
            rows.push([item.item_name,item.qty,Number(price)===item.unit_price?price:String(item.unit_price),(tax/100).toFixed(2),(amount/100).toFixed(2)]);
        }
        if(!Number.isSafeInteger(sum) || sum/100!==payload.total || taxes/100!==payload.tax_total)return null;
        return {version:1,title:'Quotation · '+payload.customer_name,layout:'visitHistory',
            columns:['Product','Qty','Unit price','Tax','Total'],rows,
            note:'Total '+payload.total.toFixed(2)+' including '+payload.tax_total.toFixed(2)+' tax. No payment or stock change.'};
    }
    function reviewSingleAction(host,row,revision,current,reopen){
        const count=row.type==='stock_count';
        approvalButton(host,count?'Review worksheet':'Review quotation',revision,async open=>{
            const draft=await request('actions/'+row.id+'/resume',{reopen});
            if(!current())return;
            if(!reviewBound(draft,row.type,row.id) || draft.recovery?.remaining!==1 ||
                !Array.isArray(draft.recovery.saved) || draft.recovery.saved.length)
                throw Error('Review could not be verified. Refresh recent actions.');
            const view=count?worksheetView(draft.payload.items):quotationView(draft.payload);
            const card=view && businessReport(view,{},true);
            if(!card)throw Error('Review details do not match. Prepare a new draft.');
            open.remove();
            const controls=$('<div class="assist-record-actions">').appendTo(feed);
            approvalButton(controls,count?'Save worksheet':'Approve quotation',revision,async button=>{
                const expected=count?view.rows.length:undefined;
                return await confirmReviewed(button,draft.token,row.type,row.id,expected,current,saved=>{
                    controls.remove();
                    if(count){
                        line('Worksheet saved for '+expected+(expected===1?' product.':' products.'));
                        recordLink(feed,'#/inventorycounts','Open Stock Counts');
                    }else{
                        quotationResult(saved.output.quotation);
                    }
                    feed.scrollTop(feed[0].scrollHeight);
                });
            });
            $('<button type="button">').text(i18n.t('lang_setup_dismiss', 'Dismiss')).appendTo(controls).on('click',()=>{
                if(!controls.find('[data-pending-change]').length)return;
                controls.remove();card.remove();line('Review dismissed. No save requested.');
            });
            card[0].scrollIntoView({block:'start'});
        });
    }
    function workflowHistory(data,revision){
        if(!workflowPage(data))return line('Action history could not be verified. Request it again.');
        const card=$('<section class="assist-workflows" aria-label="Recent actions" data-t-aria-label="lang_recent_actions">').appendTo(feed);
        const generation=scopeRevision;
        const current=()=>generation===scopeRevision && revision===turn && card[0].isConnected && access.cloud;
        let busy=false;
        function draw(page,cursors){
            card.empty();
            const heading=$('<h3 tabindex="-1">').text(page.unfinished?'Unfinished actions':'Recent actions').appendTo(card);
            $('<small>').text('Your AI Assist drafts in this outlet · '+page.types.map(t=>workflowTypes[t]).join(', ')).appendTo(card);
            const status=$('<div role="status">').appendTo(card);
            const controls=$('<div class="assist-record-actions">').appendTo(card);
            async function run(task){
                if(busy || !current())return;
                busy=true;
                card.attr('aria-busy','true');
                const buttons=card.find('button:enabled').prop('disabled',true);
                try{await task();}
                catch(error){if(current())status.text(error.message||'Unable to load actions. Try again.');}
                finally{busy=false;buttons.prop('disabled',false);card.removeAttr('aria-busy');}
            }
            function navigate(label,unfinished,stack){
                $('<button type="button">').text(label).appendTo(controls).on('click',()=>run(async()=>{
                    const params=new URLSearchParams({unfinished:unfinished?'1':'0',type:page.filter});
                    if(stack.length)params.set('before',stack.at(-1));
                    const next=await request('actions?'+params);
                    if(!current())return;
                    if(!workflowPage(next) || next.workflow_history.filter!==page.filter ||
                        next.workflow_history.unfinished!==unfinished)throw Error('Unable to verify the action list.');
                    draw(next.workflow_history,stack);
                    card.find('h3').trigger('focus');
                }));
            }
            navigate(page.unfinished?'All actions':'Unfinished',!page.unfinished,[]);
            navigate('Refresh',page.unfinished,[]);
            if(cursors.length)navigate('Previous',page.unfinished,cursors.slice(0,-1));
            if(page.next)navigate('Next',page.unfinished,[...cursors,page.next]);
            status.text(page.entries.length?'Page '+(cursors.length+1):'No matching actions in this outlet.');
            for(const row of page.entries){
                const entry=$('<div class="assist-workflow-row">').appendTo(card);
                const info=$('<div>').appendTo(entry);
                $('<strong>').text(workflowTypes[row.type]).appendTo(info);
                const created=new Date(row.created_at).toLocaleString();
                const state=$('<small>').text(created+' · '+workflowStates[row.status]).appendTo(info);
                const details=$('<div class="assist-workflow-result" role="status">');
                const check=$('<button type="button">').text(i18n.t('lang_business_check_status', 'Check status')).appendTo(entry).on('click',()=>run(async()=>{
                    details.empty().text('Checking…');
                    let outcome;
                    try{outcome=await request('actions/'+row.id);}
                    finally{details.empty();}
                    if(!current())return;
                    if(outcome?.id!==row.id || outcome.type!==row.type || !orderCount(outcome.expected) ||
                        !Array.isArray(outcome.saved) || outcome.remaining!==outcome.expected-outcome.saved.length)
                        throw Error('The action could not be verified.');
                    const expired=outcome.status==='pending' && (outcome.review_blocked==='expired' ||
                        (row.status==='expired' && !outcome.review_blocked && !outcome.reopenable && !outcome.resumable));
                    const partialOrder=row.type==='purchase_order' && outcome.status==='pending' &&
                        outcome.saved.length>0 && outcome.remaining>0;
                    const latest=expired?'expired':partialOrder?'partial':outcome.status;
                    const updateState=()=>state.text(created+' · '+(latest==='partial'?
                        i18n.t('lang_partial', 'Partial'):workflowStates[latest]));
                    if(latest!=='completed' && (latest==='partial' || Object.hasOwn(workflowStates,latest)))updateState();
                    if(expired){
                        details.text(i18n.t('lang_this_approval_expired_start_a_new_request', 'This approval expired. Start a new request.'));
                        return;
                    }
                    if(outcome.review_blocked==='read_only'){
                        if(row.type==='purchase_order')readOnlyOrders(details,outcome);
                        else details.text(i18n.t('lang_switch_out_of_read_only_mode_to_review_thi', 'Switch out of read-only mode to review this draft.'));
                        return;
                    }
                    if(outcome.status==='cancelled' && !outcome.saved.length && outcome.resumable===false){
                        details.text(i18n.t('lang_review_cancelled_no_save_requested', 'Review cancelled. No save requested.'));
                        return;
                    }
                    const reopen=outcome.reopenable===true && outcome.status==='pending' && !outcome.saved.length;
                    if(['stock_count','sale_draft'].includes(row.type) && outcome.expected===1 &&
                        (reopen || (outcome.resumable===true && ['needs_review','pending'].includes(outcome.status) && !outcome.saved.length))){
                        if(access.mode==='read'){
                            details.text(i18n.t('lang_switch_out_of_read_only_mode_to_review_thi', 'Switch out of read-only mode to review this draft.'));
                            return;
                        }
                        check.remove();
                        details.text(i18n.t('lang_reviewing_replaces_any_earlier_approval_li', 'Reviewing replaces any earlier approval link.'));
                        reviewSingleAction(details,row,revision,current,reopen);
                        return;
                    }
                    if(row.type==='purchase_order' && (outcome.status==='completed' || outcome.resumable===true || reopen)){
                        if(access.mode==='read' && outcome.status!=='completed'){
                            readOnlyOrders(details,outcome);
                            return;
                        }
                        const host=$('<div class="assist-purchase-approval">').appendTo(feed);
                        await purchaseApproval(host,{purchase_action_id:row.id,purchase_order_count:outcome.expected},revision,outcome);
                        if(latest==='completed')updateState();
                        check.remove();
                        details.text(i18n.t('lang_see_the_status_below', 'See the status below.'));
                        host[0].scrollIntoView({block:'nearest'});
                        return;
                    }
                    if(outcome.status!=='completed'){
                        details.text(outcome.status==='pending'?'No confirmation yet. Review the original request before proceeding.':
                            outcome.status==='executing'?'Still in progress. Check again before retrying.':
                            'Check the original record in POS before trying again.');
                        return;
                    }
                    const [saved]=outcome.saved;
                    if(outcome.expected!==1 || outcome.remaining!==0 || saved?.step!==0 ||
                        outcome.resumable!==false)throw Error('The saved record could not be verified.');
                    if(row.type==='sale_draft' && draftId(saved.id) && draftText(saved.quote_id))
                        recordLink(details,'#/quotes/'+saved.id,'Open '+saved.quote_id);
                    else if(row.type==='stock_count' && draftId(saved.id) && Number.isInteger(saved.item_count) && saved.item_count>0)
                        recordLink(details,'#/inventorycounts','Stock counts · '+saved.item_count+' items');
                    else if(row.type==='purchase_return' && draftId(saved.purchase_id) && draftId(saved.return_id))
                        recordLink(details,'#/receivings','View purchases');
                    else throw Error('The saved record could not be verified.');
                    updateState();
                }));
                check.attr('aria-label','Check status · '+workflowTypes[row.type]+' · '+new Date(row.created_at).toLocaleString());
                details.appendTo(entry);
            }
        }
        draw(data.workflow_history,[]);
        card[0].scrollIntoView({block:'start'});
    }

    function verifiedOrderSteps(rows,count){
        return Array.isArray(rows) && rows.length<=count && (!rows.length || savedOrders(rows,rows.length)) &&
            rows.every((row,i)=>Number.isInteger(row.step) && row.step>=0 && row.step<count &&
                (!i || row.step>rows[i-1].step));
    }
    function readOnlyOrders(details,outcome){
        const {saved,expected,remaining,status}=outcome;
        if(!verifiedOrderSteps(saved,expected) || !orderCount(remaining) ||
            !['partial','pending','needs_review'].includes(status))throw Error('The saved record could not be verified.');
        const message=i18n.t('lang_switch_out_of_read_only_mode_to_review_rem', 'Switch out of read-only mode to review remaining orders.');
        if(!saved.length){
            details.text(message);
            return;
        }
        taskTimeline(details,'Purchase order drafts',expected)(message,saved.length);
        draftLinks(details,{purchase_orders:saved});
    }
    function purchaseApproval(host,reply,revision,historyOutcome){
        const count=reply.purchase_order_count;
        const label=count>1?'Save '+count+' purchase order drafts':'Save purchase order draft';
        if(host.is(feed))host=$('<div class="assist-purchase-approval">').appendTo(host);
        const track=count>1?taskTimeline(host,'Purchase order drafts',count):()=>{};
        const linked=new Map();
        function orderResult(){
            const status=decisionResult(count===1?'Purchase order draft saved.':'Purchase order drafts saved.');
            if(count===1 && host.is('.assist-purchase-approval'))host.insertAfter(status);
        }
        const showSaved=rows=>{
            const fresh=rows.filter(row=>!linked.has(row.id));
            if(fresh.length)draftLinks(host,{purchase_orders:fresh});
            for(const row of fresh)linked.set(row.id,row.po_id);
        };
        const uncertain=button=>{
            track('Save not verified. Check Purchase Orders.');
            uncertainDraft(button,'purchase_order');
        };
        async function checkOrders(button,existing,expected=count){
            track('Checking saved orders…');
            const path='actions/'+reply.purchase_action_id;
            const outcome=existing || await request(path).catch(()=>null);
            if(revision!==turn)return;
            const complete=outcome?.status==='completed';
            const rows=outcome?.saved;
            const reopen=outcome?.reopenable===true && outcome.status==='pending' && rows?.length===0;
            if(outcome?.id!==reply.purchase_action_id || outcome.type!=='purchase_order' || outcome.expected!==count ||
                !verifiedOrderSteps(rows,count) || outcome.remaining!==count-rows.length ||
                [...linked].some(([id,po])=>!rows.some(row=>row.id===id && row.po_id===po)) ||
                (complete ? outcome.remaining!==0 || outcome.resumable!==false :
                    !['partial','needs_review','pending'].includes(outcome.status) || (!reopen && outcome.resumable!==true) || !orderCount(outcome.remaining)))
                return uncertain(button);
            showSaved(rows);
            button.remove();
            if(complete){
                track('Verified from Purchase Orders',count);
                if(expected<count)host.appendTo(feed);
                orderResult();
                feed.scrollTop(feed[0].scrollHeight);
                return;
            }
            if(reopen)line('Reviewing replaces the previous approval. The original expiry still applies.');
            else track('Interrupted after '+rows.length+' of '+count+' drafts',rows.length);
            if(!reopen && count===1)line('No purchase order draft saved. Review the remaining order.');
            approvalButton(host,reopen?'Review purchase orders':'Review remaining orders',revision,async reviewButton=>{
                const review=await request(path+'/resume',reopen?{reopen:true}:{});
                if(revision!==turn)return;
                const orders=review?.payload?.orders;
                if(!reviewBound(review,'purchase_order',reply.purchase_action_id) ||
                    review.recovery?.remaining!==outcome.remaining || !Array.isArray(review.recovery.saved) ||
                    review.recovery.saved.length!==rows.length ||
                    !review.recovery.saved.every((r,i)=>r?.id===rows[i].id && r.step===rows[i].step && r.po_id===rows[i].po_id) ||
                    !validPurchaseOrders(orders,outcome.remaining))
                    return uncertain(reviewButton);
                reviewButton.remove();
                track(reopen?'Ready for review':'Remaining orders ready for review');
                const controls=$('<div class="assist-purchase-approval">');
                renderSupplierOrders(orders,{},reopen?'Order · ':'Remaining · ','recovery',review.payload.review_currency,review.payload.price_source);
                controls.appendTo(feed);
                approvalButton(controls,reopen?label:i18n.t('lang_save_remaining_orders', 'Save remaining orders'),revision,next=>confirmOrder(review.token,next,outcome.remaining)).trigger('focus');
            }).trigger('focus');
            return;
        }
        if(historyOutcome)return checkOrders($('<span>').appendTo(host),historyOutcome);
        track('Ready for review');
        async function confirmOrder(token,button,expected=count){
            if(!draftEnvelope(token,'purchase_order',reply.purchase_action_id))
                throw Error('The review is incomplete or belongs to another outlet. Request a new review.');
            track('Saving approved drafts…');
            let saved;
            try{
                saved=await request('actions/confirm',{token});
            }catch(error){
                if(revision!==turn)return;
                if(!draftId(reply.purchase_action_id) || [401,403].includes(error.status))return uncertain(button);
                return checkOrders(button,null,expected);
            }
            if(revision!==turn)return;
            if(!verifyDraftReply(saved,'purchase_order',reply.purchase_action_id,expected) ||
                linked.size+expected!==count || saved.output.purchase_orders.some(row=>linked.has(row.id) || [...linked.values()].some(po=>po.trim()===row.po_id.trim())))
                return uncertain(button);
            button.remove();
            track('All drafts verified',count);
            if(expected<count)host.appendTo(feed);
            orderResult();
            showSaved(saved.output.purchase_orders);
            feed.scrollTop(feed[0].scrollHeight);
        }
        return approvalButton(host,label,revision,button=>confirmOrder(reply.purchase_review,button));
    }

    function parkedSale(card, sale) {
        if (!/^[a-f\d]{24}$/i.test(sale.id)) return;
        card.children('strong').first().text(i18n.t('lang_parked_sale', 'Parked sale'));
        $('<div class="assist-sale-saved" role="status">').text(
            'On hold · '+sale.number+' · Stock reserved. No payment taken.'
        ).appendTo(card);
        const actions=$('<div class="assist-record-actions">').appendTo(card);
        recordLink(actions,'#/sales/'+sale.id+'/hold','Resume sale').on('click',function(event){
            if (branch!==PosnicPro.local.get('branch_id_set')) {
                event.preventDefault();
                line('Switch back to the original outlet to resume this sale.');
            }
        });
    }
    function splitEditor(source,revision,host,available,context) {
        const options=Array.isArray(available) && available.every(m=>typeof m==='string' && m.trim()) &&
            source.methods.every(m=>available.includes(m)) ? [...new Set(available)] : [];
        const entered=new Map(Object.entries(context?.allocation || {}));
        const split={...source};
        const form=$('<form class="assist-sale-review assist-split-payment" aria-label="Split payment" data-t-aria-label="lang_split_payment">').appendTo(host);
        let busy=false;
        function draw(toggled) {
            const total=splitMinor(split);
            form.empty();
            const display=minor=>{
                const s=String(minor).padStart(split.digits+1,'0');
                return split.digits ? s.slice(0,-split.digits)+'.'+s.slice(-split.digits) : s;
            };
            const heading=$('<div class="assist-split-heading">').appendTo(form);
            $('<strong>').text(i18n.t('lang_split_payment','Split payment')).appendTo(heading);
            $('<b>').text(split.currency+' '+display(total)).appendTo(heading);
            const feedbackId='assist-split-feedback-' + ++tenderFeedbackId;
            const errors=[];
            const fields=split.methods.map((method,index)=>{
                const label=$('<label class="assist-cash-tender">').text(method==='Upi'?'UPI':method).appendTo(form);
                errors.push($('<span hidden>').attr('id',feedbackId+'-'+index).appendTo(label));
                // Native number controls can discard pasted digits before validation,
                // turning a tender the cashier entered into an empty allocation.
                return $('<input type="text" inputmode="decimal" required autocomplete="off">')
                    .val(entered.get(method) ?? '').appendTo(label);
            });
            const status=$('<p role="status">').attr('id',feedbackId).appendTo(form);
            const submit=$('<button type="submit" class="assist-inline-action">').text(i18n.t('lang_review_split', 'Review split')).appendTo(form);
            const allocate=$('<button type="button" class="assist-inline-action" data-allocate hidden>').appendTo(form);
            const update=()=>{
                allocate.prop('hidden',true).off('click');
                if(split.methods.length<2){
                    status.text(i18n.t('lang_choose_at_least_two_payment_methods', 'Choose at least two payment methods.'));
                    submit.prop('disabled',true);
                    return;
                }
                const amounts=fields.map(field=>tenderAmount(field[0],split.digits));
                const paid=amounts.reduce((sum,amount)=>sum+(amount.minor || 0),0);
                let firstError='';
                fields.forEach((field,index)=>{
                    const input=field[0], amount=amounts[index];
                    let error=amount.error || '';
                    if (!error && !input.value && paid>=total) {
                        error=i18n.t('lang_assist_split_missing','Reduce another payment, then enter an amount greater than zero.');
                    } else if (!error && input.value && amount.minor===0) {
                        error=i18n.t('lang_assist_positive_tender','Enter an amount greater than zero.');
                    }
                    if (!error && amount.minor>total) error=i18n.t('lang_assist_tender_too_large','Enter an amount no greater than the bill total.');
                    input.setCustomValidity(error);
                    errors[index].text(error);
                    field.attr('aria-describedby',error ? errors[index].attr('id') : feedbackId);
                    field.attr('aria-invalid',String(Boolean(error)));
                    if (error && !firstError) firstError=(split.methods[index]==='Upi'?'UPI':split.methods[index])+' · '+error;
                });
                if(!Number.isSafeInteger(paid))firstError=i18n.t('lang_assist_invalid_tender_amount','Enter a valid payment amount.');
                if(firstError){
                    status.text(firstError);
                    submit.prop('disabled',true);
                    return;
                }
                const left=total-paid;
                const remaining=split.currency+' '+display(Math.abs(left));
                status.text((left<0?'Over by ':'Remaining ')+remaining);
                const blank=fields.filter(field=>!field.val());
                if(blank.length>=2 && left>=blank.length){
                    const label=blank.length===fields.length?'Split evenly':'Split remaining '+remaining+' evenly';
                    allocate.prop('hidden',false).text(label).on('click',()=>{
                        if(busy || revision!==turn || !form[0].isConnected)return;
                        const each=Math.floor(left/blank.length);
                        const extra=left%blank.length;
                        blank.forEach((target,i)=>target.val(display(each+(i<extra?1:0))));
                        update();
                        if(extra)status.append(document.createTextNode(' · Extra '+split.currency+' '+display(1)+' each for '+
                            blank.slice(0,extra).map(target=>split.methods[fields.indexOf(target)]).join(', ')));
                        blank[0].trigger('focus');
                    });
                }else if(left>0 && blank.length<=1){
                    const target=blank[0] || fields[fields.length-1];
                    const index=fields.indexOf(target),method=split.methods[index];
                    const current=amounts[index].minor || 0;
                    const revised=display(current+left);
                    const label=i18n.t('lang_assist_allocate_balance','Apply {balance} to {method}')
                        .replace('{balance}',remaining).replace('{method}',method==='Upi'?'UPI':method);
                    allocate.prop('hidden',false).text(current ? label+' · '+display(current)+' → '+revised : label)
                        .on('click',()=>{
                            if(busy || !form[0].isConnected || revision!==turn)return;
                            target.val(revised).trigger('input').trigger('focus');
                        });
                }
                submit.prop('disabled',left!==0 || !form[0].checkValidity());
            };
            if(options.length){
                const group=$('<div class="assist-split-options" role="group" aria-label="Payment methods" data-t-aria-label="lang_payment_methods_2">').insertAfter(heading);
                $('<small>').text(i18n.t('lang_select_payment_methods', 'Select payment methods')).appendTo(group);
                for(const method of options){
                    const checked=split.methods.includes(method);
                    $('<button type="button" class="assist-inline-action">').text(method==='Upi'?'UPI':method)
                        .attr({'aria-pressed':String(checked),'data-split-method':method})
                        .appendTo(group).on('click',()=>{
                            if(busy || revision!==turn || !form[0].isConnected)return;
                            fields.forEach((field,i)=>entered.set(split.methods[i],field.val()));
                            if(checked)entered.delete(method);
                            split.methods=checked ? split.methods.filter(m=>m!==method) : [...split.methods,method];
                            draw(method);
                        });
                }
            }
            if(context){
                $('<button type="button" class="assist-inline-action assist-close-split">').text(i18n.t('lang_back_to_receipt', 'Back to receipt'))
                    .appendTo(form).on('click',()=>{if(!busy)context.back();});
            }
            form.off('input submit').on('input',update).on('submit',async event=>{
                event.preventDefault();
                if(busy || !form[0].isConnected || revision!==turn || sending)return;
                if(branch!==PosnicPro.local.get('branch_id_set')){visible();return;}
                update();
                if(submit.prop('disabled'))return;
                if(context || (options.length && (split.methods!==source.methods ||
                    split.methods.some(m=>!['Cash','Card','Upi'].includes(m))))){
                    const [id,version]=split.review.split(':');
                    const parts=fields.map((field,i)=>({method:split.methods[i],amount:display(tenderAmount(field[0],split.digits).minor)}));
                    busy=true;
                    form.find('input,button').prop('disabled',true);
                    status.text('Checking payment amounts…');
                    try {
                        const result=await request('cash-sales/preview',{review_id:id,revision:Number(version),split_payments:parts});
                        if(revision!==turn || !form[0].isConnected)return;
                        if(branch!==PosnicPro.local.get('branch_id_set')){visible();return;}
                        const bill=result?.receipt_summary;
                        if(result?.cash_review!==id || result.revision!==Number(version)+1 ||
                            bill?.currency!==split.currency || bill.total!==split.total ||
                            (bill.currencyDigits??2)!==split.digits || !consistentAllocation(bill,split.digits) ||
                            !bill.allocation || Object.keys(bill.allocation).length!==parts.length ||
                            !parts.every(p=>bill.allocation[p.method]===Number(p.amount)))
                            throw new Error('Payment details changed. Reopen the receipt to check the amounts.');
                        form.remove();
                        const previous=pendingCash?.preview;
                        context?.replace();
                        const next=receiptReview(host,result,true,previous);
                        if(!next)return;
                        cashConfirmation(host,id,revision,context?.onStart,context?.onFinish);
                        // Keep the decision visible without focusing the commit button.
                        const question=next.next('.assist-payment-question');
                        question.attr('tabindex','-1').trigger('focus');
                        const actions=host.children('.assist-cash-choices').last();
                        (actions[0] || question[0] || next[0]).scrollIntoView({block:'nearest',behavior:'instant'});
                    } catch(error){
                        if(revision!==turn || !form[0].isConnected)return;
                        busy=false;
                        form.find('input,button').prop('disabled',false);
                        update();
                        status.text(error.message).attr('tabindex','-1').trigger('focus');
                    }
                    return;
                }
                const parts=fields.map((field,index)=>display(tenderAmount(field[0],split.digits).minor)+' '+split.methods[index]);
                form.remove();
                input.trigger('focus');
                enqueue({priority:true,text:'Split '+parts.join(' and '),cashReview:split.review});
                queuePaused=false;renderQueue();drain();
            });
            update();
            if(toggled && !split.methods.includes(toggled)){
                form.find('[data-split-method]').filter((_,el)=>el.dataset.splitMethod===toggled).trigger('focus');
            }else fields[toggled ? split.methods.indexOf(toggled) : 0]?.trigger('focus');
            // Keep the active field visible when a new payment row increases the form height.
            if(options.length){
                const active=document.activeElement;
                const area=form.closest('.assist-feed')[0];
                if(area && form[0].contains(active)){
                    const last=allocate.prop('hidden')?submit[0]:allocate[0];
                    const rect=form[0].getBoundingClientRect();
                    if(rect.height<=area.clientHeight)form[0].scrollIntoView({block:'nearest'});
                    else if(last.getBoundingClientRect().bottom-active.getBoundingClientRect().top+12<=area.clientHeight)
                        last.scrollIntoView({block:'nearest'});
                }
            }
        }
        draw();
        return form;
    }
    function cashConfirmation(host,id,revision,onStart,onFinish,prior=pendingCash?.tenderForRevision?.()){
        pendingCash?.dismiss();
        const prompt=host.children().last().filter('.assist-payment-question');
        const card=prompt.prev('.assist-sale-review');
        if(!card.length || !id || card.data('review')!==id)return;
        const choices=$('<div class="assist-cash-choices" role="group" aria-label="Have you received the cash?" data-t-aria-label="lang_have_you_received_the_cash">').appendTo(host);
        let busy=false, uncertain=false, processing=false, selecting=false, stale=false;
        const paymentStatus=$('<p role="status" hidden>').insertBefore(choices);
        const version=card.data('version')||0, key=id+':'+version;
        const bill=card.data('bill');
        const method=paymentLabel(bill?.payment_method);
        if(bill?.split_draft)choices.removeAttr('data-t-aria-label').attr('aria-label','Payment revision required');
        else if(method||bill?.allocation)choices.removeAttr('data-t-aria-label').attr('aria-label',method?'Verify '+method+' payment':'Confirm split payments');
        if(bill?.credit)choices.removeAttr('data-t-aria-label').attr('aria-label','Confirm credit sale');
        if(bill?.payment_question)choices.removeAttr('data-t-aria-label').attr('aria-label',prompt.text());
        const cashLabels=!method && !bill?.allocation && !bill?.credit && !bill?.split_draft && bill?.cash_labels;
        const tender = $('<div class="assist-cash-tender">');
        const shortfall = $('<button type="button" data-cash-shortfall>');
        const cashControls = tender.add(shortfall);
        const digits = bill?.currencyDigits ?? 2;
        const factor = 10 ** digits;
        const received = $('<input type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done">');
        if (bill && !method && !bill.allocation && !bill.split_draft && !bill.credit && Number.isFinite(Number(bill.total))) {
            tender.appendTo(card);
            const feedbackId = 'assist-cash-feedback-' + ++tenderFeedbackId;
            const fieldId = feedbackId + '-amount';
            const exact = Number(bill.total).toFixed(digits);
            $('<label>').attr('for',fieldId).text((cashLabels?.received || i18n.t('lang_cash_received','Cash received')) + ' · ' + bill.currency).appendTo(tender);
            received.attr({id:fieldId,placeholder:exact}).appendTo(tender);
            const change = $('<output aria-live="polite">').attr('id',feedbackId).appendTo(tender);
            received.attr('aria-describedby',feedbackId);
            // A revised cart can push the tender below the fold. Surface the
            // remaining balance at the point of review without taking payment.
            shortfall.attr('aria-controls',fieldId).on('click',()=>{
                if(busy||uncertain||parking||editor||stale||revision!==turn||!received.is(':visible:enabled'))return;
                received[0].focus({preventScroll:true});
                received[0].select();
                // A replacement card can be inside the previous answer rather than
                // a direct feed child. Scroll that actual field on explicit jumps.
                tender[0].scrollIntoView({block:'center',inline:'nearest'});
                revealPayment();
            });
            card.children('.assist-draft-changes').append(shortfall);
            $('<button type="button" data-exact-cash>').text((cashLabels?.exact || i18n.t('lang_assist_exact_cash','Exact cash')))
                .appendTo(tender).on('click',()=>{
                    if(received.prop('disabled')||busy||uncertain||selecting||stale||revision!==turn||!card[0].isConnected)return;
                    received.val(exact).trigger('input').trigger('focus');
                    received[0].select();
                });
            choices.addClass('assist-cash-decision');
            received.on('input', () => {
                const text = received.val();
                const amount = tenderAmount(received[0], digits);
                // A cleared tender is a correction in progress. Never infer exact cash after an edit.
                received.prop('required',true).removeAttr('placeholder');
                let problem = text ? amount.error || '' : i18n.t('lang_assist_enter_cash','Enter the amount received or choose Exact cash.');
                let display = problem;
                shortfall.empty();
                if (!problem && text) {
                    const remaining = Math.round(Number(bill.total) * factor) - amount.minor;
                    if (remaining > 0) problem = i18n.t('lang_cash_insufficient','Enter enough cash to cover this sale.');
                    display = (remaining > 0 ? (cashLabels?.due || i18n.t('lang_balance_due_2','Balance due')) : (cashLabels?.change || i18n.t('lang_change_due','Change due'))) +
                        ' · ' + bill.currency + ' ' + (Math.abs(remaining) / factor).toFixed(digits);
                }
                if(problem && text && !amount.error) {
                    shortfall.text(display).attr('aria-label',display+' · '+(cashLabels?.received || i18n.t('lang_cash_received','Cash received')));
                }
                received[0].setCustomValidity(problem);
                received.attr('aria-invalid',String(Boolean(problem)));
                choices[0].toggleAttribute('data-invalid-cash',Boolean(problem));
                change.text(display);
                if(panel.hasClass('assist-reduced-viewport') && document.activeElement===received[0])fitVisibleArea();
                refreshApprovalButtons();
            });
        }
        // A typed amount (even a cleared one) belongs only to the next edit of this cash draft.
        function tenderForRevision(){
            if(received[0].isConnected && received.prop('required') && !uncertain && !parking)
                return {key,customerId:bill.customer_id,currency:bill.currency,digits,text:received.val()};
            return null;
        }
        if(received[0].isConnected && prior?.key===id+':'+(version-1) &&
           prior.customerId===bill.customer_id && prior.currency===bill.currency && prior.digits===digits)
            received.val(prior.text).trigger('input');
        else if(bill?.proposed_cash!==undefined)received.val(bill.proposed_cash).trigger('input');
        const tools=$('<div class="assist-record-actions">').appendTo(card);
        let editor=null,returnNotice=null;
        if (received[0].isConnected) {
            card.addClass('assist-taking-cash');
            tools.insertBefore(card.children('.assist-receipt-totals'));
        }
        const dismiss=(keepStatus=false)=>{
            card.children('.assist-draft-badge,.assist-draft-changes').remove();
            reflow?.disconnect();
            returnNotice?.remove();card.removeClass('assist-taking-cash');if(!keepStatus)paymentStatus.remove();editor?.remove();cashControls.remove();card.children('table,.assist-receipt-totals').prop('hidden',false);tools.remove();prompt.remove();choices.remove();if(pendingCash?.id===key)pendingCash=null;};
        function editCart(add,quantityChange){
            if(editor||busy||revision!==turn)return;
            editor=$('<div class="assist-cart-editor">').appendTo(card);
            const draft=bill.lines.map(row=>({
                id:row.item_id,name:row.item_name+(row.unit?' · '+row.unit:''),qty:String(row.qty),
                fixed:!row.manual_discount && (row.discount_amount || row.discount_percentage),
                original:row.manual_discount ? row.discount_percentage : 0,
                percent:row.manual_discount ? String(row.discount_percentage) : ''
            }));
            tools.add(cashControls).add(prompt).add(choices).prop('hidden',true);
            card.children('table,.assist-receipt-totals').prop('hidden',true);
            const rows=$('<div>').appendTo(editor);
            function draw(){
                rows.empty();
                for(const entry of draft){
                    const row=$('<div class="assist-cart-row">').appendTo(rows);
                    $('<strong class="assist-cart-item-name">').text(entry.name).appendTo(row);
                    entry.price=$('<div class="assist-cart-pricing">').appendTo(row);
                    $('<button type="button" class="assist-cart-remove">').attr({'aria-label':i18n.t('lang_remove_item','Remove Item')+' '+entry.name,title:i18n.t('lang_remove_item','Remove Item')}).html(icon('trash')).appendTo(row).on('click',()=>{const index=draft.indexOf(entry);
                        draft.splice(index,1);draw();recalculate();
                        const next=rows.find('.assist-cart-remove').eq(Math.min(index,draft.length-1));
                        (next.length?next:field).trigger('focus');});
                    const controls=$('<div class="assist-cart-quantity">').appendTo(row);
                    $('<span>').text(i18n.t('lang_quantity','Quantity')).appendTo(controls);
                    const stepper=$('<div class="assist-cart-stepper">').appendTo(controls);
                    const minus=$('<button type="button">').text('−').attr('aria-label',i18n.t('lang_decrease_quantity','Decrease quantity')+' '+entry.name).appendTo(stepper);
                    const qty=$('<input type="number" inputmode="decimal" min="0.001" max="100000" step="0.001" required>').val(entry.qty).attr('aria-label',i18n.t('lang_quantity_title','Qty')+' '+entry.name).appendTo(stepper);
                    const plus=$('<button type="button">').text('+').attr('aria-label',i18n.t('lang_increase_quantity','Increase quantity')+' '+entry.name).appendTo(stepper);
                    function update(){
                        entry.qty=qty.val();
                        minus.prop('disabled',!(Number(entry.qty)>1));
                        plus.prop('disabled',Number(entry.qty)>99999);
                    }
                    function adjust(delta){
                        if(busy)return;
                        const next=Math.round(Number(entry.qty)*1000)+delta*1000;
                        if(next<1||next>100000000)return;
                        const source=delta<0?minus:plus;
                        const focused=source.is(':focus');
                        qty.val(next/1000);update();recalculate();
                        if(focused && source.prop('disabled'))qty.trigger('focus');
                    }
                    minus.on('click',()=>adjust(-1));plus.on('click',()=>adjust(1));
                    qty.on('input',update).on('keydown',e=>{
                        if(e.originalEvent?.isComposing)return;
                        if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();adjust(e.key==='ArrowUp'?1:-1);}
                    }).on('wheel',e=>{if(document.activeElement===qty[0])e.preventDefault();});
                    update();
                    if(entry.fixed){
                        $('<small class="assist-line-discount">').text(i18n.t('lang_product_discount_already_applied', 'Product discount already applied')).appendTo(row);
                    }else if(entry.original!==undefined){
                        const label=$('<label class="assist-line-discount">').text(i18n.t('lang_item_discount', 'Item discount (%)')).appendTo(row);
                        $('<input type="number" min="0" max="100" step="0.01" inputmode="decimal" placeholder="0">')
                            .attr('aria-label','Item discount (%) '+entry.name).val(entry.percent).appendTo(label)
                            .on('input',function(){entry.percent=this.value;});
                    }
                }
            }
            draw();
            const lookup=$('<div class="assist-correction">').appendTo(editor);
            const field=searchItems(lookup,'',[],revision,item=>{
                if(busy)return;
                const existing=draft.find(row=>row.id===item.id);
                if(existing)existing.qty=String(Math.round((Number(existing.qty)+1)*1000)/1000);
                else draft.push({id:item.id,name:item.name,qty:'1'});
                draw();recalculate();field.val('').trigger('input').trigger('focus');
            });
            field.attr({'data-t-placeholder':'lang_item_name_or_sku',placeholder:i18n.t('lang_item_name_or_sku','Item name or SKU')});
            const status=$('<div class="assist-cart-error" role="alert" tabindex="-1" hidden>').appendTo(editor);
            // Keep a blocked send separate from validation errors and the live price.
            const unsent=$('<div class="assist-cart-unsent" role="status" aria-atomic="true">').appendTo(editor);
            editor.on('input',()=>unsent.empty());
            const footer=$('<div class="assist-cart-footer">').appendTo(editor);
            const actions=$('<div class="assist-record-actions">').appendTo(footer);
            // Native focus scrolling does not account for a sticky footer.
            // Move only the transcript and leave the document position alone.
            editor.on('focusin',event=>{
                const target=event.target;
                if(footer[0].contains(target))return;
                requestAnimationFrame(()=>{
                    if(document.activeElement!==target||!footer[0].isConnected)return;
                    const bounds=feed[0].getBoundingClientRect();
                    const rect=target.getBoundingClientRect();
                    const bottom=Math.min(bounds.bottom,footer[0].getBoundingClientRect().top)-10;
                    if(rect.bottom>bottom)feed[0].scrollTop+=rect.bottom-bottom;
                    else if(rect.top<bounds.top+8)feed[0].scrollTop+=rect.top-bounds.top-8;
                });
            });
            const billLabel=$('<label class="assist-bill-discount">').text(i18n.t('lang_bill_discount', 'Bill Discount') + ' (%)').insertBefore(lookup);
            const billRate=$('<input type="number" min="0" max="100" step="0.01" inputmode="decimal" placeholder="0">')
                .val(bill.discount_percent||'').appendTo(billLabel).on('input',recalculate);
            const adjustment=$('<div class="assist-bill-adjustment">').insertBefore(lookup);
            const panel=$('<div class="assist-draft-total" role="status" aria-atomic="true">').insertBefore(actions);
            const label=$('<span>').appendTo(panel);
            const amount=$('<strong>').appendTo(panel);
            const outlet=scopeRevision;
            let sequence=0,timer;
            const current=()=>editor?.[0]===footer.parent()[0] && panel[0].isConnected && !busy && turn===revision && outlet===scopeRevision;
            function payload(){
                const changes=draft.filter(row=>row.original!==undefined&&Number(row.percent)!==row.original)
                    .map(row=>({item_id:row.id,percent:Number(row.percent)}));
                const rate=Number(billRate.val());
                return {review_id:id,revision:version,...(rate!==(bill.discount_percent||0)?{discount_percent:rate}:{}),
                    ...(changes.length?{line_discounts:changes}:{}),lines_text:draft.map(row=>row.qty+' x @item:'+row.id).join('\n')};
            }
            function showBreakdown(quote){
                const pricing=quote.line_pricing;
                const minor=n=>Math.round(n*10**digits);
                const valid=n=>Number.isFinite(n)&&Number.isSafeInteger(minor(n));
                if(pricing?.version!==1||![pricing.subtotal,pricing.discount,pricing.rounding,quote.total].every(valid)||
                    pricing.subtotal<0||pricing.discount<0||pricing.discount>pricing.subtotal||Math.abs(pricing.rounding)>0.5||
                    minor(pricing.subtotal)-minor(pricing.discount)+minor(pricing.rounding)!==minor(quote.total)||
                    (pricing.line_adjustment!==undefined && (!Array.isArray(pricing.lines) ||
                        !reconcileReceiptAmounts({...quote,lines:pricing.lines,pricing_version:1,subtotal:pricing.subtotal,
                            discount_value:pricing.discount,discount_percent:Number(billRate.val()),
                            line_adjustment:pricing.line_adjustment,rounding:pricing.rounding},digits)))||
                    !showPrices(pricing.lines))return false;
                const parts=[];
                if(pricing.line_adjustment)parts.push('Line rounding '+(pricing.line_adjustment>0?'+':'')+pricing.line_adjustment.toFixed(digits));
                if(pricing.discount)parts.push('Bill discount −'+bill.currency+' '+pricing.discount.toFixed(digits));
                if(pricing.rounding)parts.push('Rounding '+(pricing.rounding>0?'+':'')+pricing.rounding.toFixed(digits));
                adjustment.text(parts.join(' · '));
                return true;
            }
            function showPrices(lines){
                if(!Array.isArray(lines)||lines.length!==draft.length)return false;
                const byId=new Map(lines.map(line=>[line?.item_id,line]));
                const valid=value=>Number.isFinite(value)&&value>=0&&Number.isSafeInteger(Math.round(value*10**digits));
                if(byId.size!==draft.length||draft.some(entry=>{
                    const line=byId.get(entry.id);
                    return !line||line.qty!==Number(entry.qty)||!valid(line.unit_price)||
                        !valid(line.line_total)||!valid(line.line_tax)||line.line_tax>line.line_total;
                }))return false;
                const money=value=>bill.currency+' '+value.toFixed(digits);
                for(const entry of draft){
                    const line=byId.get(entry.id);
                    const group=entry.price.empty();
                    $('<span>').text(money(line.unit_price)+' each').appendTo(group);
                    if(line.line_tax)$('<span>').text('Tax '+money(line.line_tax)).appendTo(group);
                    $('<b>').text('Line total '+money(line.line_total)).appendTo(group);
                }
                return true;
            }
            const locate=$('<button type="button" class="assist-inline-action" hidden>').insertBefore(actions);
            function locateUnavailable(error){
                const line=error.unavailableLine;
                if(!Number.isInteger(line) || line<1 || line>draft.length)return;
                const row=rows.children().eq(line-1).addClass('assist-unavailable-row');
                locate.text('Show line '+line+' · '+draft[line-1].name).prop('hidden',false).off('click').on('click',()=>{
                    if(!current())return;
                    row.find('.assist-cart-stepper input').trigger('focus');
                });
            }
            function invalidate(){
                locate.prop('hidden',true).off('click');
                rows.children().removeClass('assist-unavailable-row');
                clearTimeout(timer);
                sequence++;
                adjustment.empty();
                for(const entry of draft)entry.price.empty();
                amount.empty();
            }
            function recalculate(){
                invalidate();
                status.prop('hidden',true).empty();
                if(!draft.length){label.text(i18n.t('lang_add_an_item_to_see_the_total', 'Add an item to see the total.'));return;}
                if(rows.find('input').add(billRate).get().some(input=>!input.validity.valid)){
                    label.text(i18n.t('lang_check_quantities_and_discounts', 'Check quantities and discounts.'));return;
                }
                label.text('Calculating total…');
                const ticket=sequence;
                timer=setTimeout(async()=>{
                    if(!current()||ticket!==sequence)return;
                    try{
                        const quote=await request('cash-sales/calculate',{...payload(),line_pricing_version:1});
                        if(!current()||ticket!==sequence)return;
                        if(quote?.revision!==version || quote.currency!==bill.currency || quote.currencyDigits!==digits ||
                            !Number.isFinite(quote.total) || quote.total<0 ||
                            (quote.line_pricing!==undefined&&!showBreakdown(quote)))throw Error('Review changes to check the total.');
                        label.text((bill.allocation||bill.split_draft)&&quote.total!==bill.total?'Draft total · Check split payments':'Draft total');
                        amount.text(quote.currency+' '+quote.total.toFixed(digits));
                    }catch(error){
                        if(current()&&ticket===sequence){
                            label.text(error.message||'Review changes to check the total.');
                            locateUnavailable(error);
                        }
                    }
                },80);
            }
            showPrices(bill.lines);
            if(Number.isFinite(bill.discount_value)&&bill.discount_value)adjustment.text('Bill discount −'+bill.currency+' '+bill.discount_value.toFixed(digits));
            label.text(i18n.t('lang_draft_total', 'Draft total'));
            amount.text(bill.currency+' '+Number(bill.total).toFixed(digits));
            rows.on('input','input',recalculate);
            const save=$('<button type="button">').text(i18n.t('lang_review_changes','Review changes')).appendTo(actions);
            $('<button type="button">').text(i18n.t('lang_cancel','Cancel')).appendTo(actions).on('click',()=>{
                invalidate();editor.remove();editor=null;card.children('table,.assist-receipt-totals').add(tools).add(cashControls).add(prompt).add(choices).prop('hidden',false);
                tools.find('button').not('[data-edit-split],[data-back-to-cash]').eq(add?1:0).trigger('focus');
            });
            save.on('click',async()=>{
                if(busy||revision!==turn)return;
                if(!draft.length){field.trigger('focus');return;}
                for(const el of rows.find('input').add(billRate).get())if(!el.reportValidity())return;
                invalidate();label.text('Checking total…');
                status.prop('hidden',true).empty();
                const enabled=editor.find('input:enabled,button:enabled');
                busy=true;enabled.prop('disabled',true);
                try{
                    const updated=await request('cash-sales/preview',payload());
                    if(revision!==turn||!card[0].isConnected)return;
                    const previous=tenderForRevision();
                    dismiss();const next=$('<div>').insertBefore(card);card.remove();
                    const reviewed=receiptReview(next,updated,true,{id,version,bill});
                    cashConfirmation(next,id,revision,onStart,onFinish,previous);
                    if(reviewed?.length){
                        const heading=reviewed.children('strong').first().attr('tabindex','-1');
                        heading[0].focus({preventScroll:true});
                        // Scroll only the transcript so a tall receipt cannot displace the chat header.
                        feed[0].scrollTop+=reviewed[0].getBoundingClientRect().top-feed[0].getBoundingClientRect().top-8;
                    }
                }catch(error){
                    busy=false;
                    if(!current())return;
                    enabled.prop('disabled',false);
                    invalidate();
                    label.text(i18n.t('lang_total_pending_review', 'Total pending review'));
                    locateUnavailable(error);
                    const temporary=[429,502,503,504].includes(error.status);
                    status.text(temporary?'Review unavailable. Your edits are still here. Select Review changes to retry.':
                        error.message||'Unable to review changes. Try again.').prop('hidden',false);
                    if(document.activeElement===document.body || editor[0].contains(document.activeElement)){
                        status.trigger('focus');
                        status[0].scrollIntoView({block:'center'});
                    }
                }
            });
            if(quantityChange){
                rows.find('.assist-cart-stepper input').eq(quantityChange.index)
                    .val(quantityChange.qty).trigger('input').trigger('focus').trigger('select');
            }else if(add)field.trigger('focus');else rows.find('input').first().trigger('focus').trigger('select');
        }
        if(bill?.bundle_offer){
            $('<small>').text('Bundle offer · Fixed quantities and discount').appendTo(tools);
        }else if(bill?.lines?.every(row=>row.item_id)){
            $('<button type="button">').text(i18n.t('lang_edit_title','Edit')).appendTo(tools).on('click',()=>editCart(false));
            $('<button type="button">').text(i18n.t('lang_add_item','Add item')).appendTo(tools).on('click',()=>editCart(true));
        }
        if(Array.isArray(bill?.payment_choices)&&!bill.credit&&!bill.allocation&&!bill.bundle_offer){
            const group=$('<div class="assist-tender-options" role="group" aria-label="Payment method" data-t-aria-label="lang_payment_method">').appendTo(tools);
            for(const value of bill.payment_choices){
                if(!['Cash','Card','Upi'].includes(value))continue;
                const selected=!bill.split_draft && value===(bill.payment_method||'Cash');
                $('<button type="button">').text(paymentLabel(value))
                    .attr({'aria-pressed':String(selected),'data-tender':value}).appendTo(group)
                    .on('click',()=>{if(!selected)reviseReview({payment_method:value});});
            }
        }
        if(Array.isArray(bill?.split_choices) && !bill.credit && !bill.bundle_offer){
            const available=bill.split_choices;
            const amounts=bill.allocation || bill.split_draft;
            const initial=amounts ? Object.keys(amounts) :
                [bill.payment_method||'Cash',...available.filter(m=>m!==(bill.payment_method||'Cash'))].slice(0,2);
            const split={review:key,total:bill.total,digits,currency:bill.currency,methods:initial};
            if(validSplitForm(split) && available.every(m=>typeof m==='string' && m.trim()) &&
                initial.every(m=>available.includes(m))){
                const open=$('<button type="button" data-edit-split>').text(bill.split_draft?'Update split':bill.allocation?'Edit split':'Split payment').appendTo(tools);
                if(bill.split_draft)open.addClass('assist-rebalance-action').prependTo(tools);
                open.on('click',()=>{
                    if(sending || !suspend())return;
                    editor=splitEditor(split,revision,host,available,{
                        allocation:amounts,onStart,onFinish,
                        back:()=>{editor.remove();editor=null;resume();open.trigger('focus');},
                        replace:()=>{dismiss();card.remove();}
                    });
                });
            }
        }
        let parking=false;
        function chooseHold(enabled) {
            parking=enabled;
            card.children('strong').first().text(enabled?'Hold sale':i18n.t('lang_new_sale','New sale'));
            prompt.toggle(!enabled);
            tools.toggle(!enabled);
            cashControls.toggle(!enabled);
            choices[0].toggleAttribute('data-invalid-cash',!enabled && !received[0].validity.valid);
            choices.children().toggle(!enabled);
            choices.children('[data-park-action]').toggle(enabled);
            choices.attr('aria-label',enabled?'Hold sale':prompt.text());
            paymentStatus.text(enabled?'Reserve stock for this cart without taking payment? Resume it from New Sale → Parked.':'').prop('hidden',!enabled);
            refreshApprovalButtons();
            // The hold preview is informational. Enter must not activate the
            // reservation or post a payment when returning to checkout.
            choices.toggleClass('assist-hold-preview',enabled);
            paymentStatus.toggleClass('assist-hold-note',enabled);
            if(enabled){
                paymentStatus.attr('tabindex','-1')[0].focus({preventScroll:true});
                const end=choices[0].getBoundingClientRect().bottom;
                const start=paymentStatus[0].getBoundingClientRect().top;
                const area=feed[0].getBoundingClientRect();
                if(end-start+16<=area.height)feed[0].scrollTop+=Math.ceil(end-area.bottom+8);
                else paymentStatus[0].scrollIntoView({block:'start',inline:'nearest'});
            }else if(received.is(':visible:enabled')){
                received[0].focus({preventScroll:true});
                revealPayment();
            }else{
                prompt.attr('tabindex','-1')[0].focus({preventScroll:true});
                prompt[0].scrollIntoView({block:'center',inline:'nearest'});
            }
        }
        function followCheckoutInstruction(){
            // The active review is one live card. Keep it after the instruction
            // that changed it, with its own feedback and payment controls.
            if(host[0]!==feed[0] || !choices.nextAll('.assist-user').length)return;
            const rating=choices.next('.assist-rating');
            host.append(card,prompt,paymentStatus,choices,rating);
        }
        function verifyStock(number,canRepair){
            // An ambiguous stock write requires reconciliation outside checkout.
            dismiss(true);
            card.children('strong').first().text(i18n.t('lang_stock_verification_required', 'Stock verification required'));
            paymentStatus.prop('hidden',false).addClass('assist-price-update').attr('tabindex','-1')
                .text(number ? 'Bill '+number+' was saved. Do not take another payment. Compare the items in Sales History with the stock movements.'
                    : 'Check inventory and Sales History before retrying. Do not take another payment.');
            const actions=$('<span class="assist-record-actions">').appendTo(paymentStatus);
            if(number && canRepair){
                const note=$('<span role="status">').insertBefore(actions);
                const restore=$('<button type="button" data-restore-stock-log>').text(i18n.t('lang_restore_stock_history', 'Restore stock history')).appendTo(actions);
                restore.on('click',async()=>{
                    if(revision!==turn || restore.prop('disabled'))return;
                    if(changingAccess || !access.cloud || access.mode==='read'){
                        note.text(' Write access is required.');
                        return;
                    }
                    restore.prop('disabled',true).text('Restoring…');
                    note.text('');
                    try{
                        const saved=await request('cash-sales/'+encodeURIComponent(id)+'/repair-stock',{revision:version,hold:parking});
                        if(revision!==turn || !paymentStatus[0].isConnected)return;
                        if(saved?.sale_number!==number || !/^[a-f0-9]{24}$/i.test(saved.sales_id))
                            throw new Error('Check Sales History before continuing.');
                        paymentStatus.remove();
                        if(parking){
                            parkedSale(card,{id:saved.sales_id,number});
                            return;
                        }
                        const status=completedReceipt(card,saved,bill,'Stock history restored for '+number+'. Payment unchanged.');
                        saleActions(saved.sales_id,number,card,false);
                        status.trigger('focus');
                        revealCompletedReceipt(status);
                    }catch(error){
                        if(revision!==turn)return;
                        note.text(' '+(error.status===403?'Check access and review the sale in Sales History.':'Could not verify stock history. Check Sales History before continuing.'));
                        restore.prop('disabled',false).text(i18n.t('lang_retry_stock_history', 'Retry stock history')).trigger('focus');
                    }
                });
            }
            recordLink(actions,'#/items','Review items').on('click',()=>setOpen(false));
            recordLink(actions,'#/sales',i18n.t('lang_sales_history','Sales History')).on('click',()=>setOpen(false));
            paymentStatus.trigger('focus');
            revealReceiptAction(actions[0]);
            onFinish?.(false);
        }
        function paymentChanged(message, available){
            stale=true;
            prompt.add(tools).add(cashControls).hide();
            choices.children().hide().filter('[data-cancel-sale]').show().prop('disabled',false);
            choices.attr({'aria-label':i18n.t('lang_assist_payment_changed','Payment method changed'),'data-t-aria-label':'lang_assist_payment_changed'});
            const methods=['Cash','Card','Upi'].filter(name=>Array.isArray(available)&&available.includes(name));
            paymentStatus.empty().addClass('assist-price-update').prop('hidden',false).attr('tabindex','-1');
            $('<strong>').text(message).appendTo(paymentStatus);
            $('<span>').text(i18n.t('lang_assist_payment_unrecorded','Sale not recorded. Check any payment already received before continuing.')).appendTo(paymentStatus);
            if(methods.length){
                $('<span>').text(bill.allocation?i18n.t('lang_assist_payment_replace','Replace the split and review the full amount.'):i18n.t('lang_assist_payment_alternative','Review the full amount with another method.')).appendTo(paymentStatus);
                for(const name of methods){
                    $('<button type="button" class="assist-inline-action">').attr('data-review-method',name)
                        .text(i18n.t('lang_assist_payment_review','Review with {method}').replace('{method}',paymentLabel(name))).appendTo(paymentStatus)
                        .on('click',()=>reviseReview({payment_method:name,...(bill.allocation?{replace_split:true}:{})},'payment'));
                }
            }else $('<span>').text(i18n.t('lang_assist_payment_cancel','Cancel this checkout and review payment options in New Sale.')).appendTo(paymentStatus);
            paymentStatus.trigger('focus');
            const fits=choices[0].getBoundingClientRect().bottom-paymentStatus[0].getBoundingClientRect().top+16<=feed[0].clientHeight;
            revealReceiptAction(fits?choices[0]:paymentStatus[0]);
        }
        function blockedCatalog(message, rejectedBill=false){
            stale=true;
            parking=false;
            prompt.hide();
            tools.hide();
            cashControls.hide();
            choices.find('[data-recheck-items]').remove();
            choices.attr('aria-label','Checkout paused').removeAttr('data-t-aria-label');
            choices.children().hide().filter('[data-cancel-sale]').show().prop('disabled',false);
            paymentStatus.empty().addClass('assist-price-update').prop('hidden',false);
            $('<strong>').text(i18n.t('lang_checkout_paused', 'Checkout paused')).appendTo(paymentStatus);
            $('<span>').text(message).appendTo(paymentStatus);
            $('<span>').text(rejectedBill?'If you already received cash, do not collect it again.':'Recheck the items before taking payment, or cancel this checkout.').appendTo(paymentStatus);
            const recheck=$('<button type="button" class="assist-inline-action" data-recheck-items>')
                .text(rejectedBill?'Review checkout':'Recheck items').prependTo(choices).on('click',()=>reviseReview({},rejectedBill?'rejected':'catalog'));
            recheck.trigger('focus');
            revealReceiptAction(recheck[0]);
        }
        let needsStatus=false;
        // A slow response is not a failed sale. Stop waiting locally without
        // cancelling or replaying the write. Only a status read can unlock it.
        async function checkoutRequest(action,body){
            let notice,deadline;
            try{
                if(action==='confirm')notice=setTimeout(()=>{
                    if(revision!==turn || !card[0].isConnected)return;
                    paymentStatus.text(i18n.t('lang_still_waiting_for_the_receipt_do_not_take', 'Still waiting for the receipt. Do not take another payment.'))
                        .addClass('assist-checkout-notice').prop('hidden',false);
                    revealReceiptAction(paymentStatus[0]);
                },2000);
                return await Promise.race([
                    request('cash-sales/'+encodeURIComponent(id)+'/'+action,body),
                    new Promise((_,reject)=>{
                        deadline=setTimeout(()=>{
                            needsStatus=true;
                            reject(new Error('Receipt verification required.'));
                        },15000);
                    })
                ]);
            }finally{
                clearTimeout(notice);
                clearTimeout(deadline);
            }
        }
        const reply=async answer=>{
            if(bill?.split_draft && answer!=='cancel'){
                tools.find('[data-edit-split],[data-tender]').first().trigger('focus');
                return;
            }
            const checking=answer==='status' && uncertain && !parking;
            if(((processing||needsStatus)&&!checking)||selecting||busy||editor||revision!==turn||!choices[0].isConnected||(uncertain && !checking && answer!==(parking?'hold':'yes')))return;
            if(stale && answer!=='cancel'){
                paymentStatus.find('button').add(choices.find('[data-recheck-items],[data-cancel-sale]')).filter(':visible:enabled').first().trigger('focus');
                return;
            }
            if(answer==='park' && bill?.can_hold){chooseHold(true);return;}
            if(parking && answer==='back'){chooseHold(false);return;}
            if(parking && answer!=='hold'){
                paymentStatus.text(i18n.t('lang_choose_confirm_hold_or_back_to_checkout', 'Choose Confirm hold or Back to checkout.'));return;
            }
            if(answer==='cancel'){
                const status=card.children('.assist-cancel-status');
                const returnToComposer=choices[0].contains(document.activeElement);
                busy=true;
                choices.find('button').prop('disabled',true);
                try{
                    const result=await request('cash-sales/'+encodeURIComponent(id)+'/cancel',{revision:version});
                    if(revision!==turn)return;
                    if(result?.cancelled!==true)throw Error(i18n.t('lang_cancel_unverified','Cancellation could not be verified.'));
                    dismiss();
                    status.remove();
                    const notice=card.children('strong').first().addClass('assist-checkout-cancelled')
                        .attr('role','status').text(bill?.review_messages?.cancelled || i18n.t('lang_checkout_cancelled','Checkout cancelled.'));
                    if(returnToComposer && document.activeElement===document.body && !panel.prop('hidden')){
                        input[0].focus({preventScroll:true});
                        notice[0]?.scrollIntoView({block:'nearest',inline:'nearest'});
                    }
                    onFinish?.(false);
                }catch(error){
                    if(revision!==turn)return;
                    // The server may have cancelled the draft even if the reply
                    // was interrupted. Only offer the same idempotent cancellation.
                    busy=false;
                    if(pendingCash?.id===key)pendingCash=null;
                    tools.remove();cashControls.remove();prompt.remove();card.removeClass('assist-taking-cash');
                    choices.children().not('[data-cancel-sale]').remove();
                    (status.length?status:$('<div class="assist-cancel-status" role="alert">').appendTo(card)).text(error.message);
                    const retry=choices.find('[data-cancel-sale]').prop('disabled',false)
                        .text(i18n.t('lang_retry_checkout_cancel','Retry cancellation'));
                    if(returnToComposer && document.activeElement===document.body)retry.trigger('focus');
                    revealReceiptAction(retry[0]);
                }
                return;
            }
            if(answer==='no' && received.is(':visible:enabled')){
                // Keep the typed amount and feedback with this draft. A second
                // wait request must not append a duplicate chat message.
                const label=tender.children('label');
                if(!label.find('.assist-cash-waiting').length){
                    const waiting=$('<span class="assist-cash-waiting">').text(bill?.review_messages?.waiting || i18n.t('lang_waiting','Waiting')).prependTo(label);
                    received.one('input',()=>waiting.remove());
                }
                received[0].focus({preventScroll:true});
                revealPayment();
                return;
            }
            if(answer==='no'){line(method?'Confirm only after the '+method+' payment succeeds.':bill?.credit?'Review the credit sale before confirming.':bill?.allocation?'Confirm after all payments have been received, or cancel.':i18n.t('lang_have_you_received_the_cash','Have you received the cash?'));return;}
            if(!parking && tender[0].isConnected && !received[0].reportValidity())return;
            if(!checking && (changingAccess||!access.cloud||access.mode==='read')){line('Choose write access to record this sale.');return;}
            const fromControls=choices[0].contains(document.activeElement);
            busy=true;
            choices.find('button').prop('disabled',true);
            tools.find('button').prop('disabled',true);received.add(shortfall).prop('disabled',true);
            if(!checking)onStart?.();
            try{
                let recovered;
                if(checking){
                    paymentStatus.text('Checking the receipt…');
                    const result=await checkoutRequest('status',{revision:version});
                    if(revision!==turn)return;
                    if(result?.state==='verify_stock')return verifyStock(result.review_number,result.can_repair_stock);
                    if(result?.state==='ready' || result?.state==='processing'){
                        busy=false;
                        needsStatus=false;
                        // A credit retry must match this review. Confirm checks ownership again.
                        const retryCredit=result.state==='processing' && result.credit_retry===true && bill?.credit &&
                            result.receipt_summary?.total===bill.total && result.receipt_summary?.currency===bill.currency;
                        if(retryCredit)processing=false;
                        else if(result.state==='processing')processing=true;
                        if(processing)
                            choices.find('[data-pending-change]:visible').attr('data-checkout-processing','').prop('disabled',true);
                        else choices.find('[data-pending-change]').removeAttr('data-checkout-processing');
                        paymentStatus.text(retryCredit && result.reserved_stock===true
                            ? 'Stock was reserved before checkout stopped. Retry to restore those units and recheck the sale.'
                            : retryCredit
                            ? 'The credit check timed out before stock changed. Retry this checkout to check the balance again.'
                            : processing
                                ? 'Sale submitted. Check the receipt again or review Sales History before taking another payment.'
                                : 'No receipt found yet. Retry this checkout only if payment was received.');
                        choices.find('[data-check-receipt]').prop('disabled',false).trigger('focus');
                        refreshApprovalButtons();
                        return;
                    }
                    if(result?.state!=='recorded' || !result.receipt || result.receipt_summary?.total!==bill.total ||
                        result.receipt_summary.currency!==bill.currency || result.receipt_summary.split_draft)
                        throw new Error('Receipt not verified.');
                    recovered=result.receipt;
                }
                const saved=checking?recovered:parking
                    ? await request('cash-sales/'+encodeURIComponent(id)+'/hold',{revision:version})
                    : await checkoutRequest('confirm',{revision:version,...(received.val() ? {cash_received:decimalTender(received.val())} : {})});
                if(revision!==turn)return;
                if(parking){
                    const documentId=String(saved.sales_id||saved._id);
                    if(!/^[a-f\d]{24}$/i.test(documentId))throw new Error('Check Parked sales.');
                    dismiss();
                    parkedSale(card,{id:documentId,number:saved.sale_number||documentId});
                    if(fromControls)card.find('a').last().trigger('focus');
                    onFinish?.(true);
                    return;
                }
                const recordedId=String(saved?.sales_id||saved?._id||'');
                if(!/^[a-f\d]{24}$/i.test(recordedId) || typeof saved?.sale_number!=='string' || !saved.sale_number.trim())
                    throw new Error('Receipt not verified.');
                receiptContext=recordedId;
                followCheckoutInstruction();
                dismiss();
                const destination=card.length?card:feed;
                const receiptStatus=completedReceipt(destination,saved,bill);
                if(fromControls && document.activeElement===document.body)receiptStatus.trigger('focus');
                saleActions(receiptContext,saved.sale_number||receiptContext,destination,!checking && saved.print===true && !saved.duplicate && access.mode==='auto');
                revealCompletedReceipt(receiptStatus);
                onFinish?.(true);
            }catch(error){
                if(revision!==turn)return;
                busy=false;
                if(error.status===403 && !panel.prop('hidden'))loadOutletAccess(++accessRevision);
                if([409,503].includes(error.status) && error.code==='CHECKOUT_VERIFY_STOCK')return verifyStock(error.reviewNumber,error.canRepairStock);
                if(!error.status || error.status>=500){
                    uncertain=true;
                    paymentStatus.text(parking?'Check Parked sales or retry the hold. No payment will be submitted.':'Payment status is unknown. Check the receipt without submitting another payment.').prop('hidden',false);
                    const retryLabel=parking?'Retry hold':'Retry checkout';
                    const retry=choices.find(parking?'[data-park-action][data-pending-change]':'[data-pending-change]:visible');
                    choices.children('button').not(retry).hide();
                    retry.text(retryLabel).attr('aria-label',retryLabel).prop('disabled',processing||needsStatus);
                    if(needsStatus)retry.attr('data-checkout-processing','');
                    if(!parking){
                        card.children('strong').first().text(i18n.t('lang_checkout_awaiting_verification', 'Checkout awaiting verification'));
                        prompt.hide();
                        paymentStatus.addClass('assist-checkout-notice');
                        choices.addClass('assist-verify-receipt').removeAttr('data-t-aria-label').attr('aria-label','Verify checkout');
                        let check=choices.find('[data-check-receipt]');
                        if(!check.length)check=$('<button type="button" data-check-receipt>').text(i18n.t('lang_check_receipt', 'Check receipt'))
                            .prependTo(choices).on('click',()=>reply('status'));
                        check.show().prop('disabled',false);
                        if(checking)paymentStatus.text(i18n.t('lang_could_not_verify_this_receipt_check_again', 'Could not verify this receipt. Check again or open Sales History before taking payment.'));
                    }
                    if(fromControls||document.activeElement===document.body)
                        (checking||needsStatus?choices.find('[data-check-receipt]'):retry).trigger('focus');
                    revealReceiptAction(retry[0]);
                }else if(error.status===400 && error.code==='CHECKOUT_PAYMENT_CHANGED' && !uncertain && !parking){
                    onFinish?.(false);
                    paymentChanged(error.message,error.paymentChoices);
                }else if(error.status===400 && ['CHECKOUT_CATALOG_BLOCKED','CHECKOUT_NOT_SAVED'].includes(error.code) && !uncertain){
                    onFinish?.(false);
                    blockedCatalog(error.message,error.code==='CHECKOUT_NOT_SAVED');
                }else if(error.status===400 && error.code==='CHECKOUT_REVIEW_CHANGED' && !uncertain && !parking){
                    // The server rejected this revision before claiming the sale.
                    // Refresh only the preview. The operator must confirm again.
                    onFinish?.(false);
                    stale=true;
                    choices.children().hide().filter('[data-cancel-sale]').show().prop('disabled',false);
                    paymentStatus.text('Checking the latest sale details…').prop('hidden',false);
                    return reviseReview({},true);
                }else if(uncertain){
                    // A denied retry does not tell us whether the first request committed.
                    // Keep the warning visible and require manual reconciliation.
                    paymentStatus.text(error.message+' Check Sales History before starting another checkout.').prop('hidden',false);
                    choices.hide();
                    const actions=$('<div class="assist-record-actions">').appendTo(paymentStatus);
                    const history=recordLink(actions,'#/sales',i18n.t('lang_sales_history','Sales History'));
                    history.on('click',event=>{
                        if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button>0)return;
                        if(pendingCash?.id===key){
                            dismiss(true);
                        }
                        setOpen(false);
                    });
                    history.trigger('focus');
                    revealReceiptAction(history[0]);
                }else{
                    tools.find('button').add(received).add(shortfall).add(choices.find('button')).prop('disabled',false);
                    onFinish?.(false);
                    paymentStatus.text(error.message).prop('hidden',false).attr('tabindex','-1');
                    if(fromControls)paymentStatus.trigger('focus');
                    revealReceiptAction(paymentStatus[0]);
                }
                refreshApprovalButtons();
            }
        };
        const yes=i18n.t('lang_yes','Yes');
        const no=i18n.t('lang_no','No');
        const labels=cashLabels ? {yes:cashLabels.yes,no:cashLabels.no,cancel:cashLabels.cancel} : {
            yes:method?'Confirm '+method+' received':bill?.credit?'Record credit sale':bill?.allocation?'Confirm split payments':yes==='Yes'?'Confirm cash received':yes,
            no:no==='No'?'Not yet':no,
            cancel:i18n.t('lang_cancel','Cancel')
        };
        function interpret(text){
            const normalize=value=>value.normalize('NFC').trim().toLowerCase()
                .replace(/[.!।。！]+$/u,'').trim().replace(/^हाँ$/u,'हां');
            const value=normalize(text);
            if(!value)return null;
            if(parking){
                if(/^(?:back|back to checkout|cancel|no)$/.test(value))return 'back';
                if(/^(?:yes|ok|confirm|confirm hold|cash received|yes,? cash received|yes,? got the cash)$/.test(value))return 'review-hold';
            }
            if(bill?.can_hold && /^(?:please )?(?:hold|park|save) (?:this |the |my )?(?:cart|sale|bill|order|it)(?: for later)?$/.test(value))return 'park';
            const aliases={
                yes:method?['yes',method+' received',labels.yes]:bill?.credit?['yes',labels.yes]:bill?.allocation?['yes','all payments received',labels.yes]:['yes','cash received','yes cash received','yes, cash received','yes, got the cash','yes got the cash',labels.yes],
                no:['no','not yet',labels.no],
                cancel:['cancel',labels.cancel]
            };
            const matches=Object.keys(aliases).filter(key=>aliases[key].some(label=>normalize(label)===value));
            return matches.length===1 ? matches[0] : null;
        }
        function editQuantity(question){
            if(!bill?.lines?.length || !bill.lines.every(row=>row.item_id) || busy || uncertain || editor || parking || selecting || revision!==turn)return false;
            const text=question.trim().toLowerCase().replace(/[.!?]+$/,'')
                .replace(/^(?:(?:actually|please)[, ]+|(?:can|could) you )+/,'')
                .replace(/(?:\s+(?:instead|please))+$/,'').trim();
            const countOnly=/^(\S+) (more|less|fewer)$/.exec(text);
            const relative=countOnly ? [text,countOnly[2]==='more'?'increase':'decrease','it',countOnly[1]] :
                /^(add)\s+(\S+)\s+more(?:\s+(.+))?$/.exec(text) ||
                /^(increase|decrease)\s+(.+?)\s+by\s+(\S+)$/.exec(text);
            const absolute=/^(?:make|set|change|update)\s+(.+?)\s+(?:to\s+)?(\S+)$/.exec(text);
            if(!relative && !absolute)return false;
            const by=relative && ['increase','decrease'].includes(relative[1]);
            const value=relative ? relative[by?3:2] : absolute[2];
            const words=['zero','one','two','three','four','five','six','seven','eight','nine','ten'];
            const amount=/^\d{1,6}(?:\.\d{1,3})?$/.test(value)?Number(value):words.indexOf(value);
            if(amount<0)return false;
            const target=(relative?relative[by?2:3]:absolute[1]) || '';
            const unnamed=/^(?:it|that|this|(?:the )?(?:qty|quantity))?$/.test(target);
            const matches=bill.lines.filter(row=>unnamed || row.item_name?.toLowerCase()===target);
            if(!unnamed && !matches.length)return false;
            if(stale){line('Recheck the items before changing quantities.');return true;}
            if(bill.bundle_offer){line('This bundle has fixed quantities.');return true;}
            // The server checks the immediate conversation and bill revision before
            // applying a correction. Other multi-item bills still use the picker.
            if(unnamed && matches.length>1 && bill.can_correct_last_item===true)return false;
            const delta=relative && relative[1]==='decrease'?-amount:amount;
            const proposed=row=>relative?(Math.round(Number(row.qty)*1000)+Math.round(delta*1000))/1000:amount;
            const valid=qty=>qty>0 && qty<=100000;
            const limit='Enter a quantity from 0.001 to 100000, or remove the item in Edit.';
            if(matches.length===1){
                const next=proposed(matches[0]);
                if(!valid(next)){line(limit);return true;}
                followCheckoutInstruction();
                editCart(false,{index:bill.lines.indexOf(matches[0]),qty:next});
                return true;
            }
            followCheckoutInstruction();
            const picker=$('<div class="assist-quantity-choice" role="group" aria-label="Choose an item" data-t-aria-label="lang_choose_an_item">').appendTo(card);
            editor=picker;
            const controls=tools.add(cashControls).add(prompt).add(choices);
            controls.prop('hidden',true);
            $('<strong>').text(i18n.t('lang_which_item_should_change', 'Which item should change?')).appendTo(picker);
            function closePicker(row){
                if(editor!==picker || revision!==turn || pendingCash?.id!==key || !card[0].isConnected)return;
                picker.remove();
                editor=null;
                controls.prop('hidden',false);
                if(row)editCart(false,{index:bill.lines.indexOf(row),qty:proposed(row)});
                else{
                    tools.find('button:visible').first().trigger('focus');
                    revealPayment();
                }
            }
            for(const row of matches){
                const next=proposed(row);
                const button=$('<button type="button" data-line>').prop('disabled',!valid(next))
                    .on('click',()=>closePicker(row)).appendTo(picker);
                $('<strong>').text(row.item_name).appendTo(button);
                $('<span>').text('Line '+(bill.lines.indexOf(row)+1)+' · '+bill.currency+' '+Number(row.unit_price).toFixed(digits)+' each').appendTo(button);
                $('<b>').text(valid(next)?row.qty+' → '+next:'Out of range').appendTo(button);
            }
            if(matches.some(row=>!valid(proposed(row))))$('<small>').text(limit).appendTo(picker);
            $('<button type="button" data-back>').text(i18n.t('lang_keep_quantities', 'Keep quantities')).on('click',()=>closePicker()).appendTo(picker);
            picker.on('keydown',event=>{
                if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closePicker();}
            });
            picker.find('button:enabled').first()[0].focus({preventScroll:true});
            feed[0].scrollTop+=picker[0].getBoundingClientRect().top-feed[0].getBoundingClientRect().top-8;
            return true;
        }
        function reviseDiscount(percent){return reviseReview({discount_percent:percent});}
        async function reviseReview(changes,refreshing=false) {
            if (busy || uncertain || parking || editor || revision !== turn) return;
            busy = true;
            choices.add(tools).add(paymentStatus).find('button').prop('disabled',true);
            received.add(shortfall).prop('disabled',true);
            try {
                const updated = await request('cash-sales/preview', {review_id:id, revision:version, ...changes});
                if (revision !== turn || !card[0].isConnected) return;
                const previous=refreshing ? null : tenderForRevision();
                dismiss(); card.remove();
                const updatedCard=receiptReview(host,updated,true,{id,version,bill});
                if(!updatedCard)return;
                cashConfirmation(host,id,revision,onStart,onFinish,previous);
                if(refreshing){
                    const next=updated.receipt_summary;
                    const amount=r=>r.currency+' '+Number(r.total).toFixed(r.currencyDigits??2);
                    const notice=$('<div class="assist-price-update" role="status" tabindex="-1">')
                        .appendTo(updatedCard);
                    // Keep the operator's tender only for a refused cash sale
                    // with unchanged currency and total. Confirmation stays manual.
                    if(refreshing==='rejected' && received.val() && amount(bill)===amount(next))
                        updatedCard.find('.assist-cash-tender input').val(received.val()).trigger('input');
                    $('<strong>').text(refreshing==='payment'?i18n.t('lang_assist_payment_changed','Payment method changed'):refreshing==='catalog'?'Items rechecked':refreshing==='rejected'?'Checkout rechecked':'Sale details changed').appendTo(notice);
                    $('<span>').text(amount(bill)===amount(next)?'Total unchanged at '+amount(next):amount(bill)+' → '+amount(next)).appendTo(notice);
                    $('<span>').text(i18n.t('lang_review_the_changes_before_confirming', 'Review the changes before confirming.')).appendTo(notice);
                    notice.trigger('focus');
                    const approve=host.find('.assist-cash-choices [data-pending-change]:visible').last()[0];
                    const fits=approve && approve.getBoundingClientRect().bottom-notice[0].getBoundingClientRect().top+16<=feed[0].clientHeight;
                    revealReceiptAction(fits?approve:notice[0]);
                }
                if(changes.payment_method && !refreshing){
                    const selected=updatedCard?.find('[data-tender][aria-pressed=true]').trigger('focus')[0];
                    const actions=host.find('.assist-cash-choices').last()[0];
                    if(selected && actions && actions.getBoundingClientRect().bottom-selected.getBoundingClientRect().top+16<=feed[0].clientHeight)
                        revealReceiptAction(actions);
                }
            } catch (error) {
                if(revision!==turn || !card[0].isConnected)return;
                busy = false;
                if(refreshing==='payment'){
                    choices.find('[data-cancel-sale]').prop('disabled',false);
                    // A failed preview may have advanced the revision. Never retry a payment here.
                    paymentStatus.empty().text(i18n.t('lang_assist_payment_unverified','Could not verify the new payment method.')+' '+error.message).trigger('focus');
                    revealReceiptAction(paymentStatus[0]);
                    return;
                }
                if(refreshing==='catalog')return blockedCatalog(error.message);
                if(refreshing){
                    choices.find('[data-cancel-sale]').prop('disabled',false);
                    paymentStatus.text('Could not refresh this sale. '+error.message).prop('hidden',false);
                    const retry=$('<button type="button" class="assist-inline-action">').text(i18n.t('lang_refresh_sale', 'Refresh sale'))
                        .appendTo(paymentStatus).on('click',()=>reviseReview({},refreshing));
                    retry.trigger('focus');
                    revealReceiptAction(retry[0]);
                    return;
                }
                choices.add(tools).find('button').prop('disabled',false);
                received.add(shortfall).prop('disabled',false);
                refreshApprovalButtons();
                paymentStatus.text(error.message).prop('hidden',false);
            }
        }
        function revealPayment(){
            // A queued first paint must not pull focus away from item review.
            if(card.children('table').is(':focus') || tools.find('[data-back-to-cash]:focus').length)return;
            // Discount revisions and basket edits can finish after the message
            // has already scrolled. Keep the amount and the decision together.
            if (revision !== turn || !card[0].isConnected || host[0] !== feed[0] ||
                !received[0].isConnected || editor || parking) return;
            const primary = choices.find('[data-pending-change]')[0];
            const total = card.find('.assist-receipt-totals strong').first()[0];
            if (!primary || !total) return;
            const area = feed[0].getBoundingClientRect();
            const top = total.getBoundingClientRect().top;
            const bottom = primary.getBoundingClientRect().bottom;
            const room = area.height - 16;
            // With a software keyboard, prioritise the field and change due
            // if the entire decision cannot fit.
            const decisionsEnd = choices[0].getBoundingClientRect().bottom;
            const end = decisionsEnd - top <= room ? decisionsEnd :
                bottom - top <= room ? bottom : tender[0].getBoundingClientRect().bottom;
            const delta = end + 8 - area.bottom;
            if (delta > 0) feed[0].scrollTop += Math.ceil(delta);
            else if (top < area.top + 8 && end - top <= room)
                feed[0].scrollTop += Math.floor(Math.max(delta,top - area.top - 8));
        }
        // Resizing the chat or rotating the till can change the visible feed
        // without firing another input event. Leave item review scroll alone.
        const reflow=typeof ResizeObserver==='function'?new ResizeObserver(()=>{
            if(document.activeElement===received[0] && !selecting && !busy)revealPayment();
            else reflow.disconnect();
        }):null;
        received.on('focus',()=>reflow?.observe(feed[0])).on('blur',()=>reflow?.disconnect());
        received.on('focus input',revealPayment);
        requestAnimationFrame(revealPayment);
        function suspend(){
            if(busy||uncertain||editor||parking||revision!==turn||!card[0].isConnected)return false;
            selecting=true;
            returnNotice?.remove();returnNotice=null;
            tools.add(cashControls).add(choices).add(prompt).add(paymentStatus).hide();
            return true;
        }
        function resume(){
            if(!selecting||revision!==turn||!card[0].isConnected||pendingCash?.id!==key)return;
            selecting=false;
            returnNotice?.remove();returnNotice=null;
            host.append(card,prompt,paymentStatus,choices);
            if(stale){
                // A side question cannot reopen an invalid payment review.
                choices.add(paymentStatus).css('display','');
                refreshApprovalButtons();
                const action=choices.find('[data-recheck-items]').add(paymentStatus.find('button')).first();
                action.trigger('focus');
                revealReceiptAction(choices[0]);
                return;
            }
            tools.add(cashControls).add(choices).add(prompt).add(paymentStatus).css('display','');
            refreshApprovalButtons();
            // The picker can be much taller than the cart. Keep the decision
            // in view even when the browser anchors on the preceding message.
            feed.scrollTop(feed[0].scrollHeight);
            (received[0].isConnected?received:choices.find('button:visible').first())[0]?.focus({preventScroll:true});
            revealPayment();
            requestAnimationFrame(revealPayment);
        }
        function offerReturn(){
            if(!selecting || revision!==turn || !card[0].isConnected || salePicker || pendingCash?.id!==key)return;
            if(!returnNotice){
                returnNotice=$('<div class="assist-return-cart">');
                const text=$('<div>').appendTo(returnNotice);
                $('<strong>').text(i18n.t('lang_assist_unconfirmed_checkout','Unconfirmed checkout')).appendTo(text);
                $('<small>').text(bill.currency+' '+Number(bill.total).toFixed(digits)).appendTo(text);
                $('<button type="button" class="assist-inline-action">').text(i18n.t('lang_back_to_checkout','Back to checkout'))
                    .appendTo(returnNotice).on('click',()=>{if(!sending)resume();});
            }
            // Keep the checkout button in view after a short reply. Leave
            // the scroll position alone when the operator is reading above it.
            const pane=feed[0];
            const nearEnd=pane.scrollHeight-pane.clientHeight-pane.scrollTop<=64;
            returnNotice.appendTo(feed);
            if(nearEnd)pane.scrollTop=pane.scrollHeight;
        }
        function awaitingResolution(openingHistory=false){
            if(editor&&!busy){
                const note=editor.children('[role=status]').first();
                if(editor.hasClass('assist-quantity-choice')){
                    editor.find('button:enabled').first().trigger('focus');
                    return true;
                }
                if(editor.hasClass('assist-split-payment')){
                    editor.find('input:enabled,button:enabled').first().trigger('focus');
                    return true;
                }
                note.text(i18n.t('lang_assist_finish_cart_edit','Review or cancel your item edits first. Your message has not been sent.'));
                note[0]?.scrollIntoView({block:'center'});
                return true;
            }
            if(!busy&&!uncertain)return false;
            if(busy)paymentStatus.text(i18n.t('lang_finishing_this_checkout_your_next_request', 'Finishing this checkout. Your next request has not been sent.')).prop('hidden',false);
            else if(choices.is(':visible')){
                const warning=needsStatus?'Check the receipt before continuing.':processing?'Sale submitted. Check the receipt before continuing.':parking?'Resolve the pending hold before continuing.':'Payment status is unknown. Check the receipt or retry this checkout before continuing.';
                paymentStatus.text(openingHistory?warning:warning+' Your request has not been sent.');
            }
            const retry=choices.find(processing||needsStatus?'[data-check-receipt]':'[data-pending-change]:visible').first();
            if(uncertain&&!busy&&retry.length)retry.trigger('focus');
            revealReceiptAction(retry[0]||paymentStatus[0]);
            return true;
        }
        pendingCash={id:key,preview:{id,version,bill},reply,dismiss,tenderForRevision,interpret,reviseDiscount,editQuantity,suspend,resume,offerReturn,paused:()=>selecting,awaitingResolution,currency:bill?.currency,digits};
        for(const answer of ['yes','no','cancel']){
            const label=labels[answer];
            if(bill?.split_draft && answer!=='cancel')continue;
            const button=$('<button type="button">').text(label).appendTo(choices);
            if(answer==='cancel')button.attr('data-cancel-sale','');
            if(answer==='yes')button.attr({'data-pending-change':'','aria-label':label});
            button.on('click',()=>reply(answer));
        }
        const receiptTable=card.children('table').first();
        const comparison=card.children('.assist-draft-changes');
        if(receiptTable.length){
            $('<button type="button" data-review-items>').text(comparison.length ?
                i18n.t('lang_review_changes','Review changes') : i18n.t('lang_review_receipt_items','Review items'))
                .appendTo(choices).on('click',()=>{
                    if(busy||editor||parking||revision!==turn||!card[0].isConnected)return;
                    const destination=()=>received.is(':visible:enabled')?received[0]:
                        prompt.filter(':visible').attr('tabindex','-1')[0];
                    if(destination() && !tools.find('[data-back-to-cash]').length){
                        $('<button type="button" data-back-to-cash>').text(i18n.t('lang_back_to_payment','Back to payment'))
                            .prependTo(tools).on('click',function(){
                                const target=destination();
                                if(busy||editor||parking||revision!==turn||!target)return;
                                $(this).remove();
                                target.focus({preventScroll:true});
                                if(target===received[0])revealPayment();
                                else prompt[0].scrollIntoView({block:'center',inline:'nearest'});
                            });
                    }
                    (comparison.length?comparison:receiptTable).attr('tabindex','-1')[0].focus({preventScroll:true});
                    card[0].scrollIntoView({block:'start',inline:'nearest'});
                });
        }
        if(bill?.can_hold){
            $('<button type="button">').text(i18n.t('lang_hold_sale_2', 'Hold sale')).appendTo(choices).on('click',()=>reply('park'));
            $('<button type="button" data-pending-change data-park-action>').text(i18n.t('lang_confirm_hold', 'Confirm hold')).hide().appendTo(choices).on('click',()=>reply('hold'));
            $('<button type="button" data-park-action>').text(i18n.t('lang_back_to_checkout', 'Back to checkout')).hide().appendTo(choices).on('click',()=>reply('back'));
        }
        if(bill?.can_hold && bill.hold_requested)chooseHold(true);
        refreshApprovalButtons();
        return choices;
    }
    function kitchenDish(result,row){
        const dish=$('<div>').appendTo(result);
        $('<span>').text(row.qty+' × '+row.item_name).appendTo(dish);
        const add=$('<button type="button" data-pending-change>').text(i18n.t('lang_add_to_current_kot', 'Add to current KOT')).appendTo(dish);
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
        const actions=$('<div class="assist-file-actions">').appendTo(host),editor=$('<div class="assist-document-editor">').appendTo(host);
        const saleOptions=access.restaurant?[['kot','Kitchen order']]:[['cash_sale','Cash sale'],['sale_draft','Sales quotation']];
        for(const [type,label] of [...saleOptions,['purchase_order','Purchase order']]){
            const choice=$('<button type="button" aria-pressed="false">').text(label).appendTo(actions).on('click',async()=>{
                actions.children().attr('aria-pressed','false');
                choice.attr('aria-pressed','true');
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
                const modes=$('<div class="assist-document-modes">').appendTo(editor);
                const rowsMode=$('<button type="button">').text(i18n.t('lang_items','Items')).appendTo(modes);
                const sourceMode=$('<button type="button">').text(i18n.t('lang_extracted_item_text','Extracted item text')).appendTo(modes);
                const form=$('<div>').appendTo(editor);
                const extra=$('<div>').appendTo(editor);
                function selectMode(source){
                    rowsMode.attr('aria-pressed',String(!source));
                    sourceMode.attr('aria-pressed',String(source));
                    form.prop('hidden',source);
                    extra.prop('hidden',!source);
                }
                rowsMode.on('click',()=>selectMode(false));
                sourceMode.on('click',()=>selectMode(true));
                selectMode(false);
                const fieldLabel=$('<label>').text(purchase?'Quantity x SKU @ unit cost':'Quantity x SKU or exact item name').appendTo(form);
                const field=$('<textarea rows="4" maxlength="10000">').attr('placeholder',purchase?'2 x LIME-300 @ 45':'2 x LIME-300').val(extracted?.lines||'').appendTo(fieldLabel);
                $('<small>').text(purchase?'Use the supplier’s unit cost in shop currency. Orders are grouped by catalog supplier.':type==='kot'?'Match dishes to this outlet’s menu before choosing a table in KOT.':'POS uses current catalog prices and taxes for the reviewed rows.').appendTo(form);
                const page=$('<input type="number" min="1" value="1" aria-label="PDF page number" data-t-aria-label="lang_pdf_page_number">').appendTo(extra).prop('hidden',!isPdf);
                const language=printedLanguage(extra);
                const scan=$('<button type="button">').text(i18n.t('lang_scan_locally', 'Scan locally')).appendTo(extra);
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
                const useText=text=>{field.val(text).trigger('input');selectMode(false);field.trigger('focus');};
                $('<button type="button">').text(i18n.t('lang_use_text_without_ai', 'Use text without AI')).appendTo(extra).on('click',()=>{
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
                const format=$('<button type="button">').text(i18n.t('lang_send_edited_text_to_ai', 'Send edited text to AI')).appendTo(extra);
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
                const preview=$('<button type="button">').text(i18n.t('lang_review_item_lines_in_pos', 'Review item lines in POS')).appendTo(form);
                const result=$('<div class="assist-document-result" aria-live="polite">').appendTo(form);
                field.on('input',()=>result.empty());
                raw.on('input',()=>result.empty());
                preview.on('click',async()=>{
                    const lines=field.val().trim();if(!lines){field.trigger('focus');return;}
                    preview.prop('disabled',true);result.empty();field.prop('disabled',true);sourceMode.prop('disabled',true);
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
                            const lock=value=>{preview.add(field).add(actions.find('button')).prop('disabled',value);modes.prop('hidden',value);};
                            cashConfirmation(result,bill.cash_review,revision,()=>lock(true),saved=>{
                                if(saved){actions.find('button').prop('disabled',false);}else lock(false);
                            });
                            return;
                        }
                        const draft=await request('actions/draft',{type,payload:{source:isPdf?'pdf':'document',lines_text:lines}});
                        if(!current())return;
                        if(!reviewBound(draft,type,draft?.id) ||
                            (purchase?!validPurchaseOrders(draft.payload?.orders,draft.payload?.orders?.length):!quotationView(draft.payload)))
                            throw Error('I could not verify this review. Open the original record in POS to check it.');
                        const payload=draft.payload;
                        const group=name=>$('<div class="assist-document-group">').append($('<strong>').text(name)).appendTo(result);
                        const row=(host,name,amount)=>{
                            $('<div>').append($('<span>').text(name),$('<b>').text(amount)).appendTo(host);
                        };
                        if(purchase){
                            for(const order of payload.orders){
                                const box=group(order.supplier_name);
                                order.items.forEach((item,i)=>row(box,item.qty_ordered+' × '+item.item_name+' @ '+item.unit_cost,
                                    (order.line_totals_cents[i]/100).toFixed(2)));
                                row(box,'Order total',purchaseReviewTotal(order));
                            }
                        }else{
                            const box=group(payload.customer_name);
                            for(const [name,qty,price,,amount] of quotationView(payload).rows)row(box,qty+' × '+name+' @ '+price,amount);
                            row(box,'Tax',payload.tax_total.toFixed(2));
                            row(box,'Total',payload.total.toFixed(2));
                        }
                        approvalButton(result,purchase?'Save purchase order draft':'Save sales quotation',revision,async button=>{
                            if(!reviewBound(draft,type,draft.id) || lines!==field.val().trim())
                                throw Error('The review is incomplete or belongs to another outlet. Request a new review.');
                            preview.prop('disabled',true);field.prop('disabled',true);actions.find('button').prop('disabled',true);
                            try{
                                modes.prop('hidden',true);
                                const type=purchase?'purchase_order':'sale_draft';
                                return await confirmReviewed(button,draft.token,type,draft.id,payload.orders?.length,current,saved=>{
                                    button.remove();
                                    status.remove();
                                    fieldLabel.add(fieldLabel.next('small')).add(preview).remove();
                                    $('<p class="assist-document-success">').text(purchase?'Purchase order draft saved. Open Purchase Orders to review and receive it.':'Quotation saved. Open Quotations to continue to checkout.').appendTo(result);
                                    draftLinks(result,purchase?{purchase_orders:saved.output.purchase_orders}:{quotation:saved.output.quotation});
                                    result.find('a').first().trigger('focus');
                                });
                            }catch(error){if(current()){result.empty().text(error.message);modes.prop('hidden',false);preview.prop('disabled',false);field.prop('disabled',false);actions.find('button').prop('disabled',false);}}
                        });
                    }catch(error){if(current())result.text(error.message);}
                    finally{if(current()){
                        preview.prop('disabled',false);field.prop('disabled',false);sourceMode.prop('disabled',false);
                        result[0].scrollIntoView({block:'nearest'});
                    }}
                });
                feed.scrollTop(feed[0].scrollHeight);
            });
        }
    }
    fileInput.on('change',async function(){
        const file=this.files[0], revision=turn;this.value='';
        if(!file||!access.cloud||!currentChatSession())return;
        let attachment;
        try{
            const extension=file.name.split('.').pop().toLowerCase();
            start.prop('hidden',true);
            attachment=$('<div class="assist-local-file">').appendTo(feed);
            const header=$('<div class="assist-file-header">').appendTo(attachment);
            const mark=$('<span class="assist-file-mark">').html(icon('folder')).appendTo(header);
            const info=$('<div class="assist-file-info">').appendTo(header);
            $('<strong class="assist-file-name">').text(file.name).appendTo(info);
            $('<small>').text('On this device · '+Math.ceil(file.size/1024)+' KB').appendTo(info);
            $('<button type="button" aria-label="Remove attachment" data-t-aria-label="lang_remove_attachment"></button>').html(icon('close')).appendTo(header).on('click',()=>{attachment.remove();if(!feed.children().length)start.prop('hidden',false);input.trigger('focus');});
            feed.scrollTop(feed[0].scrollHeight);
            if(['jpg','jpeg','png'].includes(extension)){
                if(file.size>5*1024*1024)throw Error('Choose a photo under 5 MB.');
                attachment.data('readContents',()=>'');
                const bitmap=await createImageBitmap(file);
                const scale=Math.min(1,800/Math.max(bitmap.width,bitmap.height));
                const canvas=document.createElement('canvas');
                canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
                canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
                if(revision!==turn||!currentChatSession()||!attachment[0].isConnected)return;
                const png=canvas.toDataURL('image/png');
                mark.replaceWith($('<img class="assist-file-thumbnail" alt="">').attr('src',png));
                invoiceImport(attachment,revision);
                const view=fileWorkspace(attachment,file);
                documentScanner(attachment,file,revision,false,view);
                const photo=view('photo','<lang class="lang_use_as_item_photo">Use as item photo</lang>');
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
                const drafts=view('draft','<lang class="lang_create_a_transaction">Create a transaction</lang>');
                documentDrafts(attachment,file,revision,undefined,drafts);
                attachment[0].scrollIntoView({block:'start'});
                return;
            }
            if(extension==='pdf'){
                const view=fileWorkspace(attachment,file);
                documentScanner(attachment,file,revision,true,view);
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
                $('<button type="button">').text(i18n.t('lang_read_contents', 'Read contents')).appendTo(attachment).on('click',()=>{
                    attachment.removeData('scanResult');
                    enqueue({text:'Summarize this PDF',attachment:attachment[0]});renderQueue();drain();
                });
                $('<a target="_blank" rel="noopener noreferrer"><lang class="lang_view_pdf_on_this_device">View PDF on this device</lang></a>').attr('href',url).appendTo(attachment);
                attachment.find('[aria-label="Remove attachment"]').on('click',()=>{URL.revokeObjectURL(url);fileUrls.delete(url);});
                documentDrafts(attachment,file,revision,undefined,view('draft','<lang class="lang_create_a_transaction">Create a transaction</lang>'));
                attachment[0].scrollIntoView({block:'start'});
                return;
            }
            if(extension==='docx'||extension==='xlsx'||extension==='csv'||['txt','md','json','log','xml','tsv','yaml','yml'].includes(extension)||file.type.startsWith('text/')){
                if(file.size>4*1024*1024)throw Error('Local text previews support files up to 4 MB.');
                const sheet=extension==='xlsx'?await workbookSheet(file):null;
                if(revision!==turn||!currentChatSession()||!attachment[0].isConnected)return;
                const reading=extension==='docx'?documentText(file):sheet?Promise.resolve(sheet.rows.map(row=>row.join('\t')).join('\n')):file.text();
                attachment.data('readContents',()=>reading);
                const text=await reading;
                if(revision!==turn||!currentChatSession()||!attachment[0].isConnected)return;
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
        }catch(error){
            if(revision!==turn||!currentChatSession()||!attachment?.[0].isConnected)return;
            attachment.remove();
            line(error.name==='InvalidStateError'?'This image could not be opened. Choose a readable JPG or PNG.':error.message);
            input.trigger('focus');
        }
    });
    input.on('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.originalEvent?.isComposing){e.preventDefault();composer.trigger('submit',[true]);}});
    const queue=[];
    let editing=null;
    let queuePaused=false;
    // Capture the routing preference, never a grant. The API checks access
    // again when each entry runs, even if it was delayed or reordered.
    function selectedRoute(){
        if(modelTrigger.prop('disabled'))return;
        return {params:modelRequest(),label:modelTrigger.text()};
    }
    function enqueue(entry){
        entry.route=selectedRoute();
        if(entry.priority)queue.unshift(entry);
        else queue.push(entry);
    }
    function renderQueue(){
        if(!queue.length)queuePaused=false;
        const list=panel.find('.assist-queue').empty().prop('hidden',!queue.length);
        if(!queue.length)return;
        const head=$('<div class="assist-queue-head">').appendTo(list);
        $('<strong>').text((queuePaused?i18n.t('lang_paused','Paused'):i18n.t('lang_waiting','Waiting'))+' · '+queue.length).appendTo(head);
        if(queuePaused){
            $('<button type="button" class="assist-inline-action">').text(i18n.t('lang_resume_queue', 'Resume queue'))
                .prop('disabled',!!editing).appendTo(head).on('click',()=>{
                    queuePaused=false;renderQueue();drain();
                });
        }
        for(const [index,entry] of queue.entries()){
            const row=$('<div class="assist-queued-row">').appendTo(list);
            const refocus=(at,action)=>{
                const target=list.children('.assist-queued-row').eq(Math.min(at,queue.length-1)).find('[data-action='+action+']');
                (target.length?target:input).trigger('focus');
            };
            if(editing?.entry===entry){
                if(entry.route)$('<small class="assist-queued-model">').text(entry.route.label).appendTo(row);
                row.addClass('assist-editing-queue');
                const field=$('<input type="text" maxlength="1000" aria-label="Edit queued message" data-t-aria-label="lang_edit_queued_message">').val(editing.draft).appendTo(row);
                field.on('input',()=>{editing.draft=field.val();});
                const finish=save=>{
                    if(save&&!field.val().trim())return field.trigger('focus');
                    if(save){
                        const text=field.val().trim();
                        if(text!==entry.text)delete entry.movementItemId;
                        entry.text=text;
                    }
                    editing=null;renderQueue();drain();refocus(index,'edit');
                };
                $('<button type="button">').text(i18n.t('lang_save_title', 'Save')).appendTo(row).on('click',()=>finish(true));
                $('<button type="button">').text(i18n.t('lang_cancel_title', 'Cancel')).appendTo(row).on('click',()=>finish(false));
                field.on('keydown',e=>{
                    if(e.originalEvent?.isComposing)return;
                    if(e.key==='Enter'||e.key==='Escape'){
                        e.stopPropagation();e.preventDefault();finish(e.key==='Enter');
                    }
                }).trigger('focus');
                continue;
            }
            const copy=$('<div class="assist-queued-copy">').appendTo(row);
            const text=entry.label||entry.text;
            $('<span class="assist-queued-text">').text(text).attr('title',text).appendTo(copy);
            if(entry.route)$('<small>').text(entry.route.label).attr('title',entry.route.label).appendTo(copy);
            function button(name,label,click){
                $('<button type="button">').html(icon(name)).attr({'aria-label':label,title:label,'data-action':name})
                    .prop('disabled',!!editing).appendTo(row).on('click',click);
            }
            if(index>0)button('steer','Steer · send next',()=>{
                queue.splice(index,1);queue.unshift(entry);renderQueue();drain();refocus(0,'edit');
            });
            if(!entry.label)button('edit','Edit queued message',()=>{editing={entry,draft:entry.text};renderQueue();});
            button('trash','Delete queued message',()=>{queue.splice(index,1);renderQueue();drain();refocus(index,'trash');});
        }
    }
    function itemPicker(host,picker,revision){
        const cart=picker.cart_review && picker.cart_review===pendingCash?.id ? pendingCash:null;
        if(cart&&!cart.suspend()){host.remove();return;}
        host.addClass('assist-item-choice');
        const state={host,cart,picker};
        salePicker=state;
        if(typeof picker.requestedUnit==='string' && picker.requestedUnit){
            $('<p class="assist-unit-warning" role="status">')
                .text('Requested unit: '+picker.requestedUnit+'. Choosing a replacement uses '+picker.quantity+' of its selling unit. No conversion is applied.')
                .appendTo(host);
        }
        const field=searchItems(host,picker.query,picker.choices,revision,(item,keyboardChoice)=>{
            if(salePicker!==state || sending || (cart && cart!==pendingCash))return;
            const lines=picker.lines.slice();
            lines[picker.line]=picker.quantity+' x '+item.id;
            const suffix=picker.quoted!=null?' at INR '+picker.quoted+' each':'';
            const discount=picker.discountPercent?' with '+picker.discountPercent+'% off':'';
            const payment=picker.tender?.method?' by '+picker.tender.method:picker.tender?.creditCustomer?' on credit to customer #'+picker.tender.creditCustomer:picker.tender?.even?' split evenly between '+picker.tender.split.map(p=>p.method).join(' and '):picker.tender?.split?' split '+picker.tender.split.map(p=>(p.rupees?'INR ':'')+p.amount+' '+p.method).join(' and '):picker.tender?' and receive '+(picker.tender.rupees?'INR ':'')+picker.tender.amount+' cash':' for cash';
            host.remove();
            const command=picker.cart_review?'Add '+lines.join('\n')+' to this bill'+suffix:'Sell '+lines.join('\n')+suffix+discount+payment;
            enqueue({priority:true,text:command,label:picker.quantity+' × '+item.name,cashReview:picker.cart_review,keyboardChoice,selection:state});
            queuePaused=false;renderQueue();drain();
        },'cash-sales/search',{cart,quote:picker.quoted,currency:picker.currency,digits:picker.currencyDigits});
        $('<button type="button" class="assist-inline-action assist-picker-return">')
            .text(cart?i18n.t('lang_back_to_checkout','Back to checkout'):i18n.t('lang_cancel_title','Cancel'))
            .appendTo(host).on('click',()=>{
                if(salePicker!==state||sending||revision!==turn)return;
                salePicker=null;
                host.remove();
                if(picker.newDraft===true && conversation && !cart){
                    enqueue({priority:true,text:'Cancel bill setup'});
                    queuePaused=false;renderQueue();drain();
                }
                if(cart)cart.resume();else input.trigger('focus');
            });
        field.trigger('focus').trigger('select');
    }
    function searchItems(host,initial,choices,revision,onChoose,endpoint='cash-sales/search',pricing,purchaseSupplier){
        const label=$('<label class="assist-item-search">').appendTo(host);
        label.append(icon('search'));
        const search=$('<input type="search" aria-label="Search outlet items" data-t-aria-label="lang_search_outlet_items" placeholder="Search by item name or code" data-t-placeholder="lang_search_by_item_name_or_code">').appendTo(label);
        const list=$('<div class="assist-item-options" aria-live="polite">').appendTo(host);
        let serial=0,timer;
        const outlet=String(PosnicPro.local.get('branch_id_set'));
        const generation=scopeRevision;
        function sameOutlet(){
            if(generation===scopeRevision && outlet===String(PosnicPro.local.get('branch_id_set')))return true;
            clearTimeout(timer);
            ++serial;
            const restore=host[0].contains(document.activeElement);
            label.remove();
            list.empty().removeAttr('aria-busy').attr({role:'alert',tabindex:-1,'data-error':'true'})
                .text(generation===scopeRevision
                    ?t('lang_the_outlet_changed_run_this_review_again','The outlet changed. Run this review again.')
                    :t('lang_assist_reconnect','The shop, outlet or employee changed. Reconnect and check pending transactions before retrying.'));
            if(restore)list.trigger('focus');
            return false;
        }
        const options=()=>list.children('button.assist-picker-item:enabled');
        function move(event){
            if(event.originalEvent?.isComposing||event.ctrlKey||event.altKey||event.metaKey)return;
            const items=options(),index=items.index(event.target);
            if(event.key==='Escape'&&index>=0){
                event.preventDefault();event.stopPropagation();search.trigger('focus');return;
            }
            if(event.key==='Enter'&&event.target===search[0]){
                event.preventDefault();
                // A partial name can refer to several pack sizes. Require an
                // explicit choice when the outlet returns multiple items.
                if(items.length===1&&!list.find('.assist-picker-pages').length)items.first().trigger('click');
                return;
            }
            if(!items.length||!['ArrowDown','ArrowUp'].includes(event.key))return;
            event.preventDefault();
            const next=index<0?(event.key==='ArrowDown'?0:items.length-1):
                (index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;
            const button=items.eq(next).trigger('focus')[0];
            button.scrollIntoView({block:'nearest',inline:'nearest'});
        }
        search.on('keydown',move);
        list.on('keydown','button',move);
        function revealFirstChoice(){
            if(document.activeElement!==search[0])return;
            const first=list[0].firstElementChild||(list.text()?list[0]:null);
            if(!first)return;
            const bounds=feed[0].getBoundingClientRect();
            const footer=host.closest('.assist-cart-editor').find('.assist-cart-footer')[0];
            const bottom=footer?Math.min(bounds.bottom,footer.getBoundingClientRect().top):bounds.bottom;
            // Keep short clarification lists together with the question. Otherwise
            // the composer can cover a second option even on a tall phone.
            const answer=host.prevAll('.assist-answer').first()[0];
            const end=list[0].getBoundingClientRect().bottom;
            const fits=endpoint==='reports/item-options' && answer &&
                end-answer.getBoundingClientRect().top+16<=bottom-bounds.top;
            const overflow=(fits?end:first.getBoundingClientRect().bottom)-bottom;
            // Keep the query visible, even if a long result occupies several lines.
            const room=search[0].getBoundingClientRect().top-bounds.top-6;
            if(overflow>0&&room>0)feed[0].scrollTop+=Math.min(overflow+8,room);
        }
        search.on('focus',()=>requestAnimationFrame(revealFirstChoice));
        function show(choices){
            list.empty();
            if(!choices.length)list.text(i18n.t('lang_no_matching_items_try_another_name_or_code', 'No matching items. Try another name or code.'));
            choices.forEach(item=>{
                const option=$('<button type="button" class="assist-inline-action assist-picker-item">').appendTo(list);
                $('<strong>').text(item.name).appendTo(option);
                if(item.code || item.unit)$('<small>').text([item.code,item.unit].filter(Boolean).join(' · ')).appendTo(option);
                if(pricing && Number.isFinite(item.selling_price)){
                    const {currency,digits}=pricing.cart?.currency?pricing.cart:pricing;
                    const amount=currency && Number.isInteger(digits) && digits>=0 && digits<=100
                        ?currency+' '+item.selling_price.toFixed(digits):String(item.selling_price);
                    const mismatch=pricing.quote!=null && Number(pricing.quote)!==item.selling_price;
                    $('<span class="assist-shelf-price">').text((mismatch?'≠ ':'')+amount)
                        .attr('title',i18n.t('lang_selling_price','Selling Price'))
                        .toggleClass('assist-price-conflict',mismatch).appendTo(option);
                }
                option.on('click',event=>{
                    if(revision!==turn||!sameOutlet())return;
                    onChoose(item,!event.originalEvent?.detail,sameOutlet);
                });
            });
            requestAnimationFrame(revealFirstChoice);
        }
        const t=(key,fallback)=>i18n.t(key,fallback);
        function pageButton(bar,key,text,go){
            return $('<button type="button" class="assist-inline-action">').text(t(key,text)).appendTo(bar).on('click',go);
        }
        async function loadPage(query,history,focus){
            if(!sameOutlet())return;
            const current=++serial;
            const active=()=>current===serial&&revision===turn&&host[0].isConnected&&search.val().trim()===query&&sameOutlet();
            const after=history[history.length-1];
            list.attr('aria-busy','true').text(t('lang_searching','Searching…'));
            // Removing the focused pager leaves focus on the document.
            // Do not steal it back if the operator moved on during the request.
            const restore=()=>focus && document.activeElement===document.body;
            try{
                const result=await request(endpoint,{query,report_branch:outlet,...(after?{after}:{}),purchase_supplier:purchaseSupplier});
                if(!active())return;
                show(result.choices);
                if(history.length||result.next_after){
                    const bar=$('<div class="assist-picker-pages">').appendTo(list);
                    if(history.length)pageButton(bar,'lang_previous','Previous',()=>loadPage(query,history.slice(0,-1),true));
                    $('<span>').text(t('lang_page','Page')+' '+(history.length+1)).appendTo(bar);
                    if(result.next_after)pageButton(bar,'lang_next','Next',()=>loadPage(query,[...history,result.next_after],true));
                }
                if(restore()){
                    const first=options()[0]||list.find('button')[0]||search[0];
                    first.focus();first.scrollIntoView({block:'nearest',inline:'nearest'});
                }
            }catch(error){
                if(!active())return;
                const resume=history.length && (!error.status || error.status>=500 ||
                    error.status===408 || error.status===429);
                const recovery=$('<div class="assist-picker-recovery">').appendTo(list.empty());
                $('<span>').text(error.message).appendTo(recovery);
                if(resume)$('<strong>').text(t('lang_page','Page')+' '+(history.length+1)).appendTo(recovery);
                const retry=resume
                    ?pageButton(recovery,'lang_retry','Retry',()=>loadPage(query,history,true))
                    :pageButton(recovery,'lang_search_again','Search again',()=>loadPage(query,[],true));
                if(restore())retry.trigger('focus');
                requestAnimationFrame(revealFirstChoice);
            }finally{
                if(active())list.removeAttr('aria-busy');
            }
        }
        search.val(initial).on('input',()=>{
            if(!sameOutlet())return;
            clearTimeout(timer);++serial;
            const query=search.val().trim();
            list.empty().removeAttr('aria-busy');
            if(query)timer=setTimeout(()=>loadPage(query,[],false),180);
            else if(!initial && choices?.length && endpoint==='reports/item-options')show(choices);
        });
        if(initial || (choices?.length && endpoint==='reports/item-options')){
            show(choices);
            if(initial&&choices.length>=4&&endpoint!=='physical-stock/search')
                pageButton($('<div class="assist-picker-pages">').appendTo(list),'lang_search_all_matches','Search all matches',
                    ()=>loadPage(initial.trim(),[],true));
        }
        return search;
    }
    function drain(){
        if(sending||editing||queuePaused||!queue.length)return;
        if(pendingCash?.awaitingResolution()){queuePaused=true;renderQueue();return;}
        const next=queue.shift();renderQueue();send(next.text,next.attachment,next.cards,next.cashReview,next.label,undefined,next.keyboardChoice,next.selection,next.route,{movementItemId:next.movementItemId});
    }
    function refreshKitchenStatus(lookup){
        if(!access.cloud||!lookup)return;
        const prompts={floor:'Which tables have open KOTs?',oldest:'Which table has waited longest?',takeaway:'Show takeaway'};
        const table=lookup.kind==='table' && typeof lookup.table==='string' && /^[\p{L}\p{M}\p{N}_ -]{1,120}$/u.test(lookup.table);
        const question=table?'Show table '+lookup.table:Object.hasOwn(prompts,lookup.kind)?prompts[lookup.kind]:null;
        if(!question)return;
        $('<button type="button">').text(i18n.t('lang_refresh_kitchen_status', 'Refresh kitchen status')).appendTo(feed).on('click',()=>{
            enqueue({text:question});renderQueue();drain();
        });
    }
    composer.on('submit',(e,keyboardChoice=false)=>{
        e.preventDefault();const text=input.val().trim();if(!text||capture||input.val().length>1000)return;
        voiceMessage('');
        if(pendingCash?.awaitingResolution())return;
        const cards=feed.children('.assist-local-file').toArray();
        input.val('').trigger('input');enqueue({text,attachment:cards.at(-1),cards,cashReview:pendingCash?.id,keyboardChoice});renderQueue();drain();
    });
    function catalogDetails(report,revision){
        const kind=report.catalog_kind;
        const titles={seasonal_coupon:'Seasonal coupon',quantity_coupon:'Quantity discount',
            budget_coupon:'Promotion budget',group_pricing:'Group pricing',customer_contact:'Customer contact'};
        if(!Object.hasOwn(titles,kind))return;
        const outlet=scopeRevision;
        const form=$('<form class="assist-price-setup assist-catalog-details">').attr('aria-label',titles[kind]).appendTo(feed);
        const field=(label,attrs,control=$('<input>'))=>{
            const wrapper=$('<label>').text(label).appendTo(form);
            return control.attr({required:true,autocomplete:'off',...attrs}).appendTo(wrapper);
        };
        const pct=()=>field('Discount (%)',{type:'number',min:0.01,max:99.99,step:0.01,inputmode:'decimal'});
        const code=()=>field('Coupon code',{pattern:'[A-Za-z0-9_\\-]{2,32}',maxlength:32,title:i18n.t('lang_use_2_to_32_letters_digits_underscores_or', 'Use 2 to 32 letters, digits, underscores or hyphens')});
        const amount=label=>field(label+' ('+report.currency+')',{type:'number',min:0.01,max:999999999.99,step:0.01,inputmode:'decimal'});
        let command;
        if(kind==='group_pricing'){
            const group=field('Customer group',{maxlength:100}).val('Wholesale'),rate=pct();
            command=()=>/^[\p{L}\p{M}\d .'-]{1,100}$/u.test(group.val().trim()) ?
                'Give '+group.val().trim()+' customers '+Number(rate.val())+'% off':null;
        }else if(kind==='customer_contact'){
            const customer=field('Current name or phone',{maxlength:100});
            const type=field('Change',{},$('<select><option value="phone" data-t="lang_phone_title">Phone</option><option value="email" data-t="lang_email_title">Email</option></select>'));
            const value=field('New contact',{type:'tel',maxlength:20,pattern:'[+0-9 ()\\-]{7,20}'});
            type.on('change',()=>value.val('').attr(type.val()==='email'?
                {type:'email',maxlength:150,pattern:null}:{type:'tel',maxlength:20,pattern:'[+0-9 ()\\-]{7,20}'}));
            command=()=>/^(?:[\p{L}\p{M} .’'-]{1,100}|\+?\d{7,15})$/u.test(customer.val().trim()) ?
                'Update '+type.val()+' for customer '+customer.val().trim()+' to '+value.val().trim():null;
        }else if(kind==='budget_coupon'){
            const limit=amount('Total budget'),each=amount('Off per bill');
            command=()=>Number(each.val())<=Number(limit.val())?
                'Create a promotion with a budget of '+Number(limit.val()).toFixed(2)+' giving '+Number(each.val()).toFixed(2)+' off per bill':null;
        }else if(kind==='seasonal_coupon'){
            const id=code(),rate=pct(),start=field('Start date',{type:'date'}),end=field('End date',{type:'date'});
            start.on('change',()=>end.attr('min',start.val()));
            command=()=>'Create seasonal coupon '+id.val()+' for '+Number(rate.val())+'% off from '+start.val()+' through '+end.val();
        }else{
            const id=code(),rate=pct(),minimum=field('Minimum units',{type:'number',min:1,max:100000,step:1,inputmode:'numeric'});
            const sku=field('SKU (optional)',{required:false,pattern:'[A-Za-z0-9_\\-]+',maxlength:64});
            command=()=>'Create coupon '+id.val()+' for '+Number(rate.val())+'% off '+Number(minimum.val())+' or more'+
                (sku.val()?' of SKU '+sku.val():'');
        }
        const status=$('<div role="status">').appendTo(form);
        form.on('input change',()=>status.empty());
        const actions=$('<div class="assist-record-actions">').appendTo(form);
        $('<button type="submit">').text('Review '+(kind==='customer_contact'?'change':kind==='group_pricing'?'pricing':'coupon')).appendTo(actions);
        $('<button type="button">').text(i18n.t('lang_cancel_title','Cancel')).appendTo(actions).on('click',()=>{form.remove();input.trigger('focus');});
        form.on('submit',event=>{
            event.preventDefault();
            if(sending||changingAccess||access.mode==='read'||outlet!==scopeRevision||revision!==turn||
                conversation!==report.conversation_id||report.catalog_branch!==String(PosnicPro.local.get('branch_id_set')))
                return status.text(i18n.t('lang_check_your_access_and_start_a_new_review_i', 'Check your access and start a new review in this outlet.'));
            const question=command();
            if(!question)return status.text(kind==='budget_coupon'?'The discount per bill cannot exceed the budget.':'Check the name or phone number.');
            form.remove();
            send(question);
        });
    }
    function pricingSetup(report){
        const outlet=scopeRevision;
        const form=$('<form class="assist-price-setup" aria-label="Individual customer pricing" data-t-aria-label="lang_individual_customer_pricing">').appendTo(feed);
        const name=$('<input type="text" required maxlength="100" autocomplete="off" placeholder="Name or phone number" data-t-placeholder="lang_name_or_phone_number">')
            .val(report.pricingSetup.target).appendTo($('<label><lang class="lang_newcustomer_title">Customer</lang></label>').appendTo(form));
        const rate=$('<input type="number" required min="0.01" max="99.99" step="0.01" inputmode="decimal" placeholder="0.00">')
            .appendTo($('<label><lang class="lang_discount_5">Discount (%)</lang></label>').appendTo(form));
        const status=$('<div role="status">').appendTo(form);
        const actions=$('<div class="assist-record-actions">').appendTo(form);
        $('<button type="submit">').text(i18n.t('lang_review_pricing', 'Review pricing')).appendTo(actions);
        $('<button type="button">').text(i18n.t('lang_cancel_title', 'Cancel')).appendTo(actions).on('click',()=>{form.remove();input.trigger('focus');});
        form.on('submit',e=>{
            e.preventDefault();
            if(sending||changingAccess||access.mode==='read'||outlet!==scopeRevision||
                report.catalog_branch!==String(PosnicPro.local.get('branch_id_set')))
                return status.text(i18n.t('lang_check_your_outlet_and_access_before_review', 'Check your outlet and access before reviewing prices.'));
            const customer=name.val().trim();
            if(!/^(?:[\p{L}\p{M} .'-]{1,100}|\+?\d{7,15})$/u.test(customer)){
                status.text(i18n.t('lang_enter_the_exact_name_or_a_phone_number_wit', 'Enter the exact name or a phone number with 7 to 15 digits.'));
                return name.trigger('focus');
            }
            form.remove();
            send('Give customer '+customer+' '+Number(rate.val())+'% off');
        });
    }
    async function send(question,attachment,cards=[],cashReview,label,groupId,keyboardChoice,selection,route=selectedRoute(),{supplierSelection,purchaseSupplier,purchaseCurrency,basketSelection,stockSelection,movementItemId}={}){
        if(!currentChatSession()||pendingCash?.awaitingResolution())return;
        const named=namedDocument(question,cards);
        if(named?.card)attachment=named.card;
        const invoiceAttached=attachment?.isConnected&&$(attachment).data('openInvoice');
        const importPhoto=(/\b(?:import|add|create|extract)\b/i.test(question)||
            invoiceAttached&&/\b(?:bring in|load)\b/i.test(question))&&
            /\b(?:items?|products?|skus?)\b/i.test(question)&&
            /\b(?:invoices?|bills?|receipts?)\b/i.test(question)&&
            (/\b(?:photo|image|picture|scan|attached|uploaded)\b/i.test(question)||
                attachment&&/\bfrom\b/i.test(question)||
                invoiceAttached&&/\b(?:pics?|photos|pictures|images|scanned|read|extract)\b/i.test(question))&&
            !/\b(?:how|never|not|don['’]t|without|cancel|pdfs?|xlsx|csv|excel|spreadsheet|gallery)\b/i.test(question);
        const local=importPhoto||named||fileQuestion(question)&&(attachment||/\b(above|attached|uploaded|this|that)\b|\bpage\s+\d+\b|\b(?:the|my) (?:pdf|file|document|spreadsheet)\b/i.test(question));
        feed.find('.assist-wallet-refresh,.assist-profile-switch,.assist-price-setup,.assist-period-selection,.assist-supplier-choices,.assist-purchase-choices,.assist-basket-choices').remove();
        feed.find('[data-quote-percentage]').remove();
        const revision=turn;sending=true;line(label||question,true,!!local);
        const pending=$('<span class="assist-pending" role="status" aria-label="AI Assist is responding" data-t-aria-label="lang_ai_assist_is_responding"><i></i><i></i><i></i></span>').appendTo(feed);
        feed.scrollTop(feed[0].scrollHeight);
        composer.attr('aria-busy','true');
        let elapsedTimer;
        if(keyboardChoice && document.activeElement===document.body)pending.attr('tabindex','-1').trigger('focus');
        try{
            await openingAccess;
            if(revision!==turn)return;
            if(pendingCash?.awaitingResolution())return;
            const answer=!local && pendingCash?.interpret(question);
            if(salePicker && !selection){
                if(answer){
                    line('Choose an item or go back to checkout before confirming payment.');
                    salePicker.host.find('input').trigger('focus');
                    return;
                }
                salePicker.host.remove();
                salePicker=null;
            }
            if(!local && pendingCash?.paused() && !selection){
                if(/^(?:resume|back to|return to|continue) (?:the |my )?(?:checkout|cart|bill|sale)[.!]?$/i.test(question.trim())){
                    pendingCash.resume();return;
                }
                if(answer){
                    line('Go back to checkout and review the amount before confirming or cancelling.');
                    return;
                }
            }
            if(answer){
                if(pendingCash.id!==cashReview){line('Review the cash total above and reply again.');return;}
                await pendingCash.reply(answer);return;
            }
            if (!local && pendingCash && pendingCash.id === cashReview) {
                if(pendingCash.editQuantity(question))return;
                const change = question.trim().replace(/(?:[,;]\s*|\s+and\s+)(?:complete|finish|finali[sz]e)\s+(?:(?:this|the|my)\s+)?(?:sale|bill|checkout)[.!]?$/i,'');
                const discount = /^(?:(?:please|apply|add|give|set|take)\s+)*(?:a\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:discount|off)(?:\s+(?:(?:on|to|for)\s+)?(?:this|the|current)\s+(?:sale|bill|cart))?[.!]?$/i.exec(change);
                if (discount) { await pendingCash.reviseDiscount(Number(discount[1])); return; }
            }
            // A question can interrupt payment. Keep the reviewed basket and cash
            // entry, but require a visible return to checkout before payment.
            if(pendingCash && !selection && !pendingCash.suspend())pendingCash.dismiss();
            if(local){
                if(!access.cloud){
                    const offer=access.state==='expired'?'renew':access.state==='community'?'signup':null;
                    if(importPhoto&&offer==='signup'){
                        line(i18n.t('lang_assist_manual_invoice_items','In Inventory → Items, check each invoice SKU and add missing items.\nReceive stock separately. Photo import requires Cloud.'),false,true);
                        cloudOffer(offer);return;
                    }
                    line(offer==='renew'?'Renew Posnic Cloud to read attachments on this device.':offer?'Reading attachments on this device is available with Posnic Cloud.':'Reopen AI Assist to check file access for this outlet.',false,true);
                    cloudOffer(offer);return;
                }
                if(named?.message){line(named.message,false,true);return;}
                if(importPhoto){
                    const photos=cards.filter(el=>el.isConnected&&$(el).data('openInvoice'));
                    if(!photos.length){
                        line('Attach a JPG or PNG supplier invoice. Choose Import invoice products to check each SKU before saving.',false,true);
                    }else if(photos.length>1||photos[0]!==attachment){
                        line('Choose Import invoice products on the photo you want to use.',false,true);
                    }else{
                        line('Check the scanned products below. Only new products can be imported. Stock stays at zero until you receive the delivery.',false,true);
                        $(attachment).appendTo(feed).data('openInvoice')();
                    }
                    return;
                }
                if(!attachment?.isConnected){line('Attach the document to this chat so I can read it.',false,true);return;}
                const card=$(attachment),read=card.data('readContents');
                if(!read){line('This attachment has no readable text preview yet.',false,true);return;}
                try{
                    const requested=question.match(/\bpage\s+(\d+)\b/i);
                    const scan=card.data('scanResult');
                    let scanned=scan&&(!requested||Number(requested[1])===scan.page)?scan:null;
                    let content=scanned?scanned.text:await read();
                    if(revision!==turn||!currentChatSession())return;
                    const pages=card.data('textPages'),number=requested?Number(requested[1]):1;
                    const emptyPage=requested&&pages&&number>=1&&number<=pages.length&&!pages[number-1].trim();
                    if(!scanned&&card.data('scanPage')&&(emptyPage||(!content.trim()&&(!requested||pages&&number>=1&&number<=pages.length)))){
                        card.data('showScanner')?.();
                        scanned=await card.data('scanPage')(number);
                        if(!scanned)return;
                        content=scanned.text;
                    }
                    if(revision!==turn||!currentChatSession()||!access.cloud)return;
                    if(!attachment.isConnected){line('The attachment was removed.',false,true);return;}
                    const name=scanned?scanned.source:card.find('.assist-file-name').text();
                    line(fileAnswer(content,named?.question||question,name,scanned?(scanned.page?[content]:undefined):card.data('textPages'),scanned?.page||1),false,true);
                    if(!content.trim())card.data('showScanner')?.();
                }catch(error){if(revision===turn&&currentChatSession())line('I couldn’t read this attachment. '+error.message,false,true);}
                return;
            }
            const client={surface:window.electronAPI?'desktop':'web',locale:navigator.language,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone};
            if(client.surface==='desktop' && /\bback[ -]?ups?\b/i.test(question)){
                try{client.local_backup=(await window.electronAPI.desktop.capabilities()).backup===true;}catch{ /* Older desktop shells may lack capabilities. */ }
            }
            feed.find('.assist-setting-card').trigger('retireSetting');
            if(!pendingRefund)feed.find('.assist-refund-review').trigger('retireRefund');
            feed.find('.assist-receipt-day').remove();
            if(revision!==turn)return;
            const selected=route||selectedRoute();
            const started=performance.now();
            const elapsed=()=>((performance.now()-started)/1000).toFixed(1)+' s';
            const waiting=$('<span class="assist-running" aria-hidden="true">').appendTo(pending);
            elapsedTimer=setInterval(()=>{
                if(revision!==turn||!pending[0].isConnected){clearInterval(elapsedTimer);return;}
                waiting.text(i18n.t('lang_assist_response_wait','Waiting for response')+' · '+elapsed());
            },1000);
            const draftActions=feed.find('.assist-sale-review .assist-record-actions').last();
            const checkoutDraft=!cashReview&&draftActions.data('checkoutDraft')||undefined;
            const r=await request('ask',{question,checkout_draft:checkoutDraft,conversation_id:conversation,pricing_group_id:groupId,supplier_selection:supplierSelection,basket_selection:basketSelection,stock_selection:stockSelection,movement_item_id:movementItemId,purchase_supplier:purchaseSupplier,purchase_currency:purchaseCurrency,client,cart_review:cashReview,invoice_context:/^#\/?invoices\/([a-f0-9]{24})$/i.exec(location.hash)?.[1],receipt_context:receiptContext,customer_context:/^#\/?customers\/([a-f0-9]{24})$/i.exec(location.hash)?.[1],quote_context:/^#\/?quotes\/([a-f0-9]{24})$/i.exec(location.hash)?.[1],...(selected?.params||modelRequest())});if(revision!==turn||!currentChatSession())return;
            if(checkoutDraft){
                if(!r.checkout_draft_active)draftActions.removeData('checkoutDraft');
                if(r.cash_review||r.split_amounts)draftActions.remove();
            }
            await refreshOpenReports(r,revision);
            if(revision!==turn||!currentChatSession())return;
            clearInterval(elapsedTimer);
            if(performance.now()-started>=1000){
                $('<small class="assist-request-duration">').text(i18n.t('lang_assist_response_time','Response received in {time}').replace('{time}',elapsed())).insertBefore(pending);
            }
            if(r?.intent==='workflow_history')return workflowHistory(r,revision);
            if(!r || !budgetReportValid(r) || !validNameReport(r) || !draftControlValid(r)){
                line('I could not verify this review. Open the original record in POS to check it.');
                return;
            }
            if(r.stock_review!=null || r.stock_snapshot!=null){
                conversation=r.conversation_id;
                adjustmentCard(r,revision);
                feedback(r.exchange_id,r.feedback_state);
                return;
            }
            if(r.transfer_review!=null || r.transfer_snapshot!=null || (r.intent==='stock_transfer' && r.presentation)){
                conversation=r.conversation_id;
                stockTransferCard(r,revision);
                feedback(r.exchange_id,r.feedback_state);
                return;
            }
            if(!completeReportGroup(r)){
                showReportProblem(r);
                return;
            }
            conversation=r.conversation_id;
            if(r.purchase_review){
                const signed=draftEnvelope(r.purchase_review,'purchase_order',r.purchase_action_id);
                if(!signed)throw Error('The review is incomplete or belongs to another outlet. Request a new review.');
                renderSupplierOrders(signed.payload.orders,r.scope,i18n.t('lang_draft_for','Draft for '),'initial',signed.payload.review_currency,signed.payload.price_source);
                dismissibleDraft(purchaseApproval(feed,r,revision),revision,r.purchase_action_id,'purchase_order',r.purchase_review);
                feedback(r.exchange_id,r.feedback_state);
                feed.scrollTop(feed[0].scrollHeight);
                return;
            }
            if(r.invoice_list || r.intent==='cancelled_invoices'){
                feed.find('.assist-invoice-list .assist-record-actions button').remove();
                const newest=cancelledInvoiceList(r);
                feedback(r.exchange_id,r.feedback_state);
                if(newest)feed[0].scrollTop+=newest.getBoundingClientRect().top-feed[0].getBoundingClientRect().top-8;
                else feed.scrollTop(feed[0].scrollHeight);
                return;
            }
            if(selection) salePicker=null;
            if(r.split_amounts || r.cash_review)feed.find('form.assist-split-payment').remove();
            if(r.split_amounts && validSplitForm(r.split_amounts))pendingCash?.dismiss();
            const approvalView=approvalCard(r);
            const availabilityChange=['archive','restore'].includes(r.catalog_kind);
            if(r.proposal && (availabilityChange || Object.hasOwn(r,'review_details') || r.catalog_kind==='customer_contact') &&
                (!approvalView || !r.catalog_branch || r.catalog_branch!==String(PosnicPro.local.get('branch_id_set')))){
                approvalView?.card.remove();
                line('The review is incomplete or belongs to another outlet. Request a new review.');
                return;
            }
            let orderStatus;
            if(r.setting_review || r.setting_status){
                if(!['settings_action','setting_status'].includes(r.intent) || r.proposal || r.action ||
                    r.cash_review || r.invoice_payment_review || r.restaurant_enable || r.receipt_print){
                    line('Request a separate setting review.');return;
                }
                settingCard(r,revision,question);
            }else if(!approvalView && !r.invoice_payment_review) {
                if(r.cash_review){
                    if(!receiptReview(feed,r)){
                        pendingCash?.dismiss();
                        feed.scrollTop(feed[0].scrollHeight);
                        return;
                    }
                }else if(r.expense_review)expenseCard(r,revision);
                else if(r.sale_review){
                    const view=quotationView(r.quotation_review.payload);
                    const card=view && businessReport(view,{},true);
                    if(card)card.addClass('assist-quotation-preview');
                    else{
                        line('I could not verify this review. Open the original record in POS to check it.');
                        return;
                    }
                }else if(r.refresh===true && r.page==='onlineorders' && r.intent==='guided_help'){
                    orderStatus=line(r.answer).attr({'data-order-status':'',role:'status','aria-atomic':'true'});
                }else if(r.recent_sales)recentSales(r.recent_sales,r.scope);else if(r.sales_summary)salesSummary(r.sales_summary);else answerLine(r);
            }
            if(r.pricingSetup && r.catalog_kind==='group_pricing' && !r.proposal)pricingSetup(r);
            if(!r.proposal && (r.intent==='catalog_setup' || (r.catalog_kind==='budget_coupon' &&
                r.pendingBudgetCoupon?.budget===null && r.pendingBudgetCoupon.each===null && !r.pendingBudgetCoupon.code)))
                catalogDetails(r,revision);
            receiptContext=r.receipt_print?.id||r.receipt_context||receiptContext;
            const split=r.split_amounts;
            if(split && !validSplitForm(split)){
                line(i18n.t('lang_assist_split_unavailable','The split payment details are incomplete. Reopen the sale to review the payment.'));
            }else if(split){
                splitEditor(split,revision,feed,r.split_choices);
            }
            if(r.cart_item_choice){
                const choice=r.cart_item_choice;
                const options=$('<div class="assist-record-actions">').appendTo(feed);
                const choose=item=>{
                    if(revision!==turn)return;
                    options.remove();
                    const verb=choice.adding?'Add':'Remove';
                    const suffix=choice.adding?' to this bill':' from this bill';
                    enqueue({priority:true,text:verb+' '+item.id+suffix,label:verb+' '+item.name,cashReview:choice.review});
                    queuePaused=false;renderQueue();drain();
                };
                if(choice.adding)searchItems(options,'',[],revision,choose).trigger('focus');
                else for(const item of choice.choices){
                    $('<button type="button" class="assist-inline-action">').text(item.qty+' × '+item.name)
                      .appendTo(options).on('click',()=>choose(item));
                }
            }
            if(r.item_picker)itemPicker($('<div class="assist-item-choice">').appendTo(feed),r.item_picker,revision);
            let reviewItems;
            if(r.cash_review){
                const choices=cashConfirmation(feed,r.cash_review,revision);
                // Do not interrupt someone composing a follow-up or navigating away.
                const fromComposer=keyboardChoice && document.activeElement===input[0] &&
                    !input.val() && !queue.length && !panel.prop('hidden');
                if(!r.receipt_summary?.hold_requested && (fromComposer || document.activeElement===pending[0])){
                    if(r.receipt_summary?.review_items)reviewItems=choices?.find('[data-review-items]');
                    else {
                        const cash=feed.find('.assist-sale-review .assist-cash-tender input:enabled').last();
                        (cash.length?cash:input).trigger('focus');
                    }
                }
            }
            if(r.action?.type==='sale_checkout' && r.action.lines_text){
                const preview=await request('checkout/preview',{lines_text:r.action.lines_text});
                if(revision!==turn)return;
                const basket=preview.payload;
                const card=$('<section class="assist-sale-review">').appendTo(feed);
                $('<strong>').text(i18n.t('lang_sale_draft', 'Sale draft')).appendTo(card);
                const summary=preview.receipt_summary;
                if(summary){
                    const digits=summary.currencyDigits;
                    if(!Number.isInteger(digits) || digits<0 || digits>4 ||
                        !Array.isArray(summary.lines) || !summary.lines.length || !reconcileReceiptAmounts(summary,digits) ||
                        summary.total!==basket.total || summary.lines.length!==basket.lines.length ||
                        !summary.lines.every((line,i)=>line.item_id===basket.lines[i].item_id &&
                            line.qty===basket.lines[i].qty && line.unit_price===basket.lines[i].unit_price)){
                        card.remove();
                        throw new Error('The basket amounts could not be verified. Check the items in New Sale.');
                    }
                }
                const table=$('<table class="assist-preview-lines">').appendTo(card);
                const header=$('<tr>').appendTo($('<thead>').appendTo(table));
                for(const title of [i18n.t('lang_item','Item'),i18n.t('lang_qty','Qty'),summary?i18n.t('lang_line_total','Line total'):i18n.t('lang_unit_price','Unit price')])$('<th scope="col">').text(title).appendTo(header);
                const body=$('<tbody>').appendTo(table);
                for(const [index,item] of basket.lines.entries()){
                    const row=$('<tr>').appendTo(body);
                    const name=$('<td>').text(item.item_name).appendTo(row);
                    if(summary)$('<small>').text(i18n.t('lang_unit_price','Unit price')+' '+item.unit_price).appendTo(name);
                    $('<td>').text(item.qty).appendTo(row);
                    $('<td>').text(summary?summary.lines[index].line_total.toFixed(summary.currencyDigits):item.unit_price).appendTo(row);
                }
                if(summary){
                    const digits=summary.currencyDigits;
                    const footer=$('<tfoot>').appendTo(table);
                    const amount=(label,value)=>{
                        const row=$('<tr>').appendTo(footer);
                        $('<th scope="row" colspan="2">').text(label).appendTo(row);
                        $('<td>').text(summary.currency+' '+value.toFixed(digits)).appendTo(row);
                    };
                    amount(i18n.t('lang_module_tax','Tax'),summary.tax);
                    if(summary.rounding)amount(i18n.t('lang_rounding','Rounding'),summary.rounding);
                    amount(i18n.t('lang_total','Total'),summary.total);
                }
                const actions=$('<div class="assist-record-actions">').appendTo(card);
                const branch=String(preview.scope.branch_id);
                actions.data('checkoutDraft',{branch_id:branch,lines_text:basket.lines.map(l=>l.qty+' x '+l.item_id).join('\n')});
                const current=()=>String(PosnicPro.local.get('branch_id_set'))===branch && revision===turn;
                approvalButton(actions,'Review cash payment',revision,async button=>{
                    if(!current())throw new Error('The outlet changed. Prepare the basket again.');
                    const other=actions.find('button').not(button).prop('disabled',true);
                    try{
                        const bill=await request('cash-sales/preview',{lines_text:basket.lines.map(l=>l.qty+' x '+l.item_id).join('\n')});
                        if(!current())return;
                        card.remove();
                        receiptReview(feed,bill);
                        cashConfirmation(feed,bill.cash_review,revision);
                    }finally{other.prop('disabled',false);refreshApprovalButtons();}
                });
                approvalButton(actions,'Open in New Sale',revision,async button=>{
                    if(!current())throw new Error('The outlet changed. Prepare the basket again.');
                    if(PosnicPro.sales.addSalesLineTable?.length || $('#sales_new_items_table [name="addSalesLineItemId"]').length)
                        throw new Error('Finish or hold the current sale before opening this basket.');
                    PosnicPro.sales.loadDocumentIntoCart({lines:basket.lines,honour:false,
                        isCurrent:()=>current() && location.hash==='#/sales/new',
                        onSkipped:()=>line('Some items could not be added. Review the cart before taking payment.'),
                        onLoaded:()=>line('Basket opened in New Sale. Choose the payment method at checkout.')});
                    actions.remove();
                });
            }
            feed.find('[data-return-selection]').remove();
            reportActions(r);
            if(r.intent==='loyalty_points' && /^[a-f0-9]{24}$/i.test(r.customer_id)){
                const actions=$('<div class="assist-record-actions assist-wallet-actions" role="group" aria-label="Loyalty balance" data-t-aria-label="lang_loyalty_balance">').appendTo(feed);
                const current=()=>revision===turn && conversation===r.conversation_id &&
                    r.scope?.branch_id===String(PosnicPro.local.get('branch_id_set'));
                $('<a>').attr('href','#/customers/'+r.customer_id).text(i18n.t('lang_view_customer', 'View customer')).appendTo(actions).on('click',event=>{
                    if(!current())event.preventDefault();
                    else if(!event.ctrlKey && !event.metaKey && !event.shiftKey)setOpen(false);
                });
                if(r.can_refresh===true)$('<button type="button" class="assist-wallet-refresh">').text(i18n.t('lang_refresh_points', 'Refresh points')).appendTo(actions).on('click',()=>{
                    if(!current()||sending||queue.length)return;
                    enqueue({text:'Refresh'});renderQueue();drain();
                });
            }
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
            stockChoices(r,revision,conversation);
            if(Array.isArray(r.promotion_choices) && r.promotion_choices.length &&
                r.scope?.branch_id===String(PosnicPro.local.get('branch_id_set')) &&
                ['promotion_margin','promotion_windows'].includes(r.intent) &&
                (!r.period || (r.intent==='promotion_margin' && /^(today|yesterday|(?:last_)?(?:week|month|year))$/.test(r.period)))){
                const period=!r.period?'':' '+(['week','month','year'].includes(r.period)?'this '+r.period:r.period.replace('_',' '));
                const choices=$('<div class="assist-record-actions assist-coupon-choices" role="group" aria-label="Choose a coupon" data-t-aria-label="lang_choose_a_coupon">').appendTo(feed);
                for(const code of new Set(r.promotion_choices.slice(0,4))){
                    if(typeof code!=='string'||!/^[A-Z0-9_-]{2,32}$/.test(code))continue;
                    const prompt=r.intent==='promotion_windows'?'Compare sales before and after coupon code "'+code+'"':
                        'Was coupon code "'+code+'" profitable'+period+'?';
                    $('<button type="button">').text(code).appendTo(choices).on('click',()=>{
                        if(revision!==turn||conversation!==r.conversation_id||sending||
                            r.scope.branch_id!==String(PosnicPro.local.get('branch_id_set')))return;
                        choices.remove();
                        enqueue({text:prompt});renderQueue();drain();
                    });
                }
            }
            if(r.pending_receipts!==undefined){
                const n=r.pending_receipts?.count;
                const periods=['Today','Yesterday','All time'];
                const prompts=periods.map(period=>'Show last '+n+' receipts from '+period.toLowerCase());
                const sameOutlet=()=>typeof r.pending_receipts?.branch==='string' && r.pending_receipts.branch===String(PosnicPro.local.get('branch_id_set'));
                if(r.intent==='clarification' && Number.isInteger(n) && n>=1 && n<=100 && sameOutlet() &&
                    Array.isArray(r.suggestions) && r.suggestions.length===3 && prompts.every((text,i)=>r.suggestions[i]===text)){
                    const controls=$('<div class="assist-record-actions assist-receipt-period" role="group">')
                        .attr('aria-label','Newest '+n+' receipts by period').appendTo(feed);
                    periods.forEach((period,i)=>{
                        $('<button type="button">').text(period).appendTo(controls).on('click',()=>{
                            if(!controls[0].isConnected || revision!==turn || conversation!==r.conversation_id ||
                                !sameOutlet() || sending || editing || capture || queue.length || queuePaused || pendingCash?.awaitingResolution())return;
                            controls.remove();
                            enqueue({text:prompts[i],cards:[]});
                            drain();
                        });
                    });
                }
            }else if(r.period_selection===true && r.intent==='clarification'){
                const historyChoice='Show unsold stock for all time';
                const valid=Array.isArray(r.suggestions) && r.suggestions.length<=8 &&
                    r.suggestions.every(text=>typeof text==='string' && (text===historyChoice || /^(?:today|yesterday|(?:this|last) (?:week|month|year))$/.test(text)));
                if(valid){
                    const controls=$('<div class="assist-record-actions assist-period-selection" role="group" aria-label="Report period" data-t-aria-label="lang_report_period">').appendTo(feed);
                    for(const text of new Set(r.suggestions)){
                        $('<button type="button" class="assist-inline-action">').text(text===historyChoice?'All time':text[0].toUpperCase()+text.slice(1)).appendTo(controls)
                            .on('click',()=>{
                                if(!controls[0].isConnected || revision!==turn || conversation!==r.conversation_id ||
                                    sending || editing || capture || queue.length || pendingCash?.awaitingResolution())return;
                                // The selected button is removed by send. Preserve the draft and keyboard focus.
                                if(controls[0].contains(document.activeElement))input[0].focus({preventScroll:true});
                                enqueue({text,cards:[]});
                                drain();
                            });
                    }
                }
            }else if(r.intent==='item_availability' && r.replacements?.options?.length){
                const host=$('<div class="assist-basket-choices assist-replacements" role="group" aria-label="Check a replacement" data-t-aria-label="lang_check_a_replacement">').insertAfter(feed.children('.assist-answer').last());
                $('<strong>').text(i18n.t('lang_check_a_replacement', 'Check a replacement')).appendTo(host);
                const {basket,options}=r.replacements;
                const recheck=(event,choices,question)=>{
                    if(sending || editing || revision!==turn || !host[0].isConnected || conversation!==r.conversation_id ||
                        r.scope?.branch_id!==String(PosnicPro.local.get('branch_id_set')))return;
                    const swaps=new Map(choices.map(o=>[o.original,o.id]));
                    const lines=basket.map(row=>row.qty+' x @item:'+(swaps.get(row.id)||row.id)).join('\n');
                    if(host[0].contains(document.activeElement))input.trigger('focus');
                    send(question,null,[],null,question,null,!event.originalEvent?.detail,null,route,
                        {basketSelection:{enquiry:'availability',lines}});
                };
                const plan=options.filter(o=>o.recommended);
                if(plan.length>1){
                    const button=$('<button type="button" class="assist-inline-action assist-picker-item assist-basket-plan">').appendTo(host);
                    const title=i18n.t('lang_check_all_replacements','Check all replacements');
                    $('<strong>').text(title).appendTo(button);
                    const changes=plan.map(o=>o.qty+' × '+o.from+' → '+o.to);
                    for(const change of changes)$('<small>').text(change).appendTo(button);
                    button.on('click',event=>recheck(event,plan,title+' · '+changes.join(', ')));
                }
                for(const [i,option] of options.entries()){
                    const label=option.qty+' × '+option.to;
                    const button=$('<button type="button" class="assist-inline-action assist-picker-item">').appendTo(host);
                    $('<strong>').text((i+1)+'. '+label).appendTo(button);
                    const price=r.presentations?.[1]?.rows?.[i]?.[3];
                    $('<small>').text(['Instead of '+option.from,price && price+' each'].filter(Boolean).join(' · ')).appendTo(button);
                    button.on('click',event=>recheck(event,[option],'Check '+label+' instead of '+option.from));
                }
            }else if(r.intent==='catalog_setup' && (r.catalog_kind==='bundle' ||
                (r.catalog_kind==='branch_share' && r.branches?.length))){
                const share=r.catalog_kind==='branch_share';
                const host=$('<div class="assist-item-choice assist-catalog-setup">').appendTo(feed);
                const form=$('<div class="assist-new-price">');
                const field=(label,control)=>control.appendTo($('<label>').text(label).appendTo(form));
                const name=field(share?'Product SKU':'Bundle name',$('<input type="text" autocomplete="off">').attr('maxlength',share?64:100));
                let target,discount;
                if(share){
                    if(r.search){
                        const selected=$('<div role="status">');
                        const search=searchItems($('<div>').appendTo(host),'',[],revision,item=>{
                            search.val('').trigger('input');
                            name.val(item.code).trigger('input');
                            selected.text(item.name+' · '+item.code);
                            target.trigger('focus');
                        },'reports/item-options');
                        selected.appendTo(host);
                        search.on('input',()=>name.val('').trigger('input'));
                        name.on('input',()=>selected.empty());
                    }
                    target=field('Destination outlet',$('<select>').append($('<option value="">').text(i18n.t('lang_choose_an_outlet', 'Choose an outlet'))));
                    for(const branch of r.branches){
                        const label=branch.name+(branch.code?' · '+branch.code:'');
                        target.append($('<option>').val(branch.code||branch.name).text(label));
                    }
                }else{
                    discount=field('Discount % (optional)',$('<input type="text" inputmode="decimal" maxlength="5" placeholder="0">'));
                    target=field('Quantities and products',$('<input type="text" maxlength="350" placeholder="2 iced teas and 1 fruit cake">'));
                    target.parent().css('flex-basis','100%');
                }
                const action=$('<button type="button" class="assist-inline-action">').text(share?'Review copy':'Review bundle').appendTo(form);
                const valid=()=>!!target.val().trim() && (share?/^[\w-]{1,64}$/.test(name.val().trim()):
                    !!name.val().trim() && (!discount.val() || /^\d{1,2}(?:\.\d{1,2})?$/.test(discount.val())));
                const update=()=>action.prop('disabled',!valid());
                action.on('click',()=>{
                    if(!valid() || sending || revision!==turn || conversation!==r.conversation_id ||
                       r.catalog_branch!==String(PosnicPro.local.get('branch_id_set')))return;
                    const command=share?'Assign SKU '+name.val().trim()+' to branch '+target.val():
                        'Create bundle named '+name.val().trim()+' with '+target.val().trim()+
                        (Number(discount.val())?' at '+discount.val()+'% off':'');
                    input.val(command).trigger('input');
                    composer.trigger('submit');
                });
                form.on('input change',update).appendTo(host);
                update();
            }else if(r.intent==='invoice_search_input' || r.intent==='order_number_input'){
                const order=r.intent==='order_number_input';
                const options={
                    number:['Invoice number','Find invoice number '],
                    customer:['Customer name','Find invoices for customer '],
                    phone:['Phone number','Find invoices by phone '],
                    product:['Product name','Find invoices containing ']
                };
                const host=$('<div class="assist-item-choice">').appendTo(feed);
                const form=$('<div class="assist-new-price assist-invoice-search">').appendTo(host);
                const choice=$('<select>');
                if(!order){
                    choice.appendTo($('<label>').text(i18n.t('lang_search_by', 'Search by')).appendTo(form));
                    for(const [field,[name]] of Object.entries(options))choice.append($('<option>').val(field).text(name));
                    choice.val(r.field || 'number');
                }
                const label=$('<label>').text(order?'Order or receipt number':'Search value').appendTo(form);
                const value=$('<input type="text" autocomplete="off" maxlength="100">').appendTo(label);
                const action=$('<button type="button" class="assist-inline-action">').text(order?'Review invoice':'Search invoices').appendTo(form);
                const valid=()=>{
                    const text=value.val().trim();
                    if(order || choice.val()==='number')return /^[\w./-]{1,100}$/.test(text);
                    if(choice.val()==='phone')return /^\+?[\d() -]+$/.test(text) && /^\d{5,15}$/.test(text.replace(/\D/g,''));
                    return !!text;
                };
                const update=()=>action.prop('disabled',!valid());
                choice.on('change',()=>{value.val('').trigger('focus');update();});
                action.on('click',()=>{
                    if(!valid() || sending || revision!==turn || conversation!==r.conversation_id ||
                        r.branch_id!==String(PosnicPro.local.get('branch_id_set')))return;
                    const text=value.val().trim();
                    const command=order?'Convert sales order #'+text+' to invoice':options[choice.val()][1]+text;
                    input.val(command).trigger('input');
                    input.trigger('focus');
                    composer.trigger('submit');
                });
                value.on('input',update).on('keydown',event=>{
                    if(event.key==='Enter'){event.preventDefault();action.trigger('click');}
                });
                update();
            }else if(r.intent==='catalog_price_input' && ['price','cost'].includes(r.catalog_kind) &&
                /^[A-Z]{3}$/.test(r.currency) && (r.search || r.sku)){
                const host=$('<div class="assist-item-choice assist-price-input">').appendTo(feed);
                const cost=r.catalog_kind==='cost';
                const selected=$('<div role="status">');
                const form=$('<div class="assist-new-price">');
                const label=$('<label>').text((cost?'Purchase cost':'Selling price')+' ('+r.currency+')').appendTo(form);
                const amount=$('<input type="text" inputmode="decimal" autocomplete="off">').appendTo(label);
                const review=$('<button type="button" class="assist-inline-action">').text(i18n.t('lang_review_change', 'Review change')).appendTo(form);
                let sku=r.sku;
                const valid=()=>/^[\w-]{1,64}$/.test(sku||'') && /^\d{1,8}(?:\.\d{1,2})?$/.test(amount.val().trim());
                const update=()=>review.prop('disabled',!valid());
                const submit=()=>{
                    if(!valid() || sending || revision!==turn || conversation!==r.conversation_id ||
                       r.catalog_branch!==String(PosnicPro.local.get('branch_id_set')))return;
                    const command=(cost?'Set purchase cost for ':'Set selling price for ')+'SKU '+sku+' to '+r.currency+' '+amount.val().trim();
                    input.val(command).trigger('input');
                    composer.trigger('submit');
                };
                review.on('click',submit);
                amount.on('input',update).on('keydown',event=>{
                    if(event.key==='Enter'){event.preventDefault();submit();}
                });
                let search;
                if(!sku){
                    const lookup=$('<div>').appendTo(host);
                    search=searchItems(lookup,'',[],revision,item=>{
                        sku=item.code;
                        if(!/^[\w-]{1,64}$/.test(sku||'')){
                            selected.text(i18n.t('lang_choose_a_product_with_a_valid_sku_or_edit', 'Choose a product with a valid SKU, or edit it in Items.'));
                            form.hide();return;
                        }
                        selected.text(item.name+' · SKU '+sku);
                        search.val('').trigger('input');
                        form.show();update();amount.trigger('focus');
                    },'reports/item-options');
                    search.on('input',()=>{
                        if(search.val()){sku=null;selected.empty();form.hide();update();}
                    });
                }else selected.text('SKU '+sku);
                selected.appendTo(host);
                form.appendTo(host).toggle(Boolean(sku));
                if(typeof r.value==='string'){
                    const preset=/^([a-z]{3}|rs\.?|[₹$€£])\s*(\d{1,8}(?:\.\d{1,2})?)$/i.exec(r.value);
                    if(preset && (preset[1].toUpperCase()===r.currency ||
                       (r.currency==='INR' && /^(?:rs\.?|₹)$/i.test(preset[1]))))amount.val(preset[2]);
                }
                update();
                (search||amount).trigger('focus');
            }else if(r.intent==='price_estimate_help' && r.basket_picker){
                const picker=r.basket_picker;
                const host=$('<div class="assist-item-choice assist-basket-choices">').appendTo(feed);
                searchItems(host,picker.query,picker.choices,revision,(item,keyboard)=>{
                    if(sending || !host[0].isConnected)return;
                    const lines=picker.lines.map((line,index)=>index===picker.line ?
                        picker.quantity+' x @item:'+item.id : line).join('\n');
                    const action=picker.enquiry==='stock' && picker.actionLabel ? picker.actionLabel :
                        picker.enquiry==='price'?'Check price':picker.enquiry==='alternatives'?'Find alternatives':'Check stock';
                    const label=action+' · '+(picker.enquiry==='stock'?'':picker.quantity+' × ')+item.name;
                    send(label,null,[],null,label,null,keyboard,null,route,{basketSelection:{enquiry:picker.enquiry,lines}});
                },'reports/item-options').trigger('focus').trigger('select');
            }else if(r.suggestions?.length){
                const choices=$('<div class="assist-record-actions">').appendTo(feed);
                const quoteRate=r.intent==='price_estimate_help' && r.suggestions.length===2 &&
                    /^Compare (\d{1,3}(?:\.\d{1,2})?)% as tax$/.exec(r.suggestions[0])?.[1];
                const quoteChoice=quoteRate && Number(quoteRate)<=100 &&
                    r.suggestions[1]==='Compare '+quoteRate+'% as discount';
                const creditMenu=r.intent==='help' && r.credit_choice?.kind==='menu' && r.suggestions.length===3;
                if(creditMenu)choices.attr({role:'group','aria-label':r.answer});
                if(quoteChoice)choices.attr({'data-quote-percentage':'',role:'group','aria-label':r.answer});
                const cashierPicker=r.intent==='employee_sales' && r.employee_options?.length &&
                    r.suggestions.every(prompt=>r.employee_options.some(o=>o.name===prompt));
                if(cashierPicker)choices.attr({role:'group','aria-label':'Choose a cashier'});
                const receiptDay=r.intent==='receipt_help' && r.mode==='clarification' && r.pending_receipt_window;
                if(receiptDay)choices.addClass('assist-receipt-day');
                if(r.intent==='purchase_return_review')choices.attr('data-return-selection','');
                const profileSwitch=['recommend','history'].includes(r.customer_profile);
                if(profileSwitch)choices.addClass('assist-profile-switch assist-sales-downloads');
                const contactFilters=r.intent==='customer_matches' && r.matchField ? new Map([
                    ['Find duplicate customer accounts','Email or phone'],['Find duplicate customers by phone','Phone only'],['Find duplicate customers by email','Email only']
                ]) : null;
                if(contactFilters){
                    const title='Matching contacts · '+(r.matchField==='phone'?'Phone only':r.matchField==='email'?'Email only':'Email or phone');
                    choices.addClass('assist-buyer-groups assist-contact-filter').attr({role:'group','aria-label':title});
                    $('<strong class="assist-group-label">').text(title).appendTo(choices);
                }
                if(r.intent==='lapsed_customers' && r.inactivity_window){
                    const title='No purchases in the last '+r.inactivity_window;
                    choices.addClass('assist-buyer-groups assist-inactivity').attr({role:'group','aria-label':title});
                    $('<strong class="assist-group-label">').text(title).appendTo(choices);
                }
                if(['customer_segments','repeat_buyers','returning_customers'].includes(r.intent)){
                    const group=r.scope?.repeatGroup;
                    const title=group==='all'?'All repeat buyers':group==='same'?'Repeat buyers on one day only':
                        group==='separate'?'Buyers who returned on another day':'View repeat customers';
                    choices.addClass('assist-buyer-groups').attr({role:'group','aria-label':title});
                    $('<strong class="assist-group-label">').text(title).appendTo(choices);
                }
                if(r.intent==='invoice_payment_details')choices.addClass('assist-payment-methods').attr({role:'group','aria-label':invoiceLabel(r.invoice_payment_language,'Payment method'),lang:['hi','ta'].includes(r.invoice_payment_language)?r.invoice_payment_language:'en'});
                for(const prompt of r.purchase_return_choice || r.intent==='invoice_payment_details' ? r.suggestions : r.suggestions.slice(0,r.sales_grouping || r.intent==='duplicate_products' ? 4 : 3)){
                    if(typeof prompt!=='string')continue;
                    const ending=r.customer_invoice_choices && /phone ending in (\d{4})/i.exec(prompt);
                    const couponReview=r.catalog_kind==='quantity_coupon'&&r.intent==='catalog_existing'&&
                        typeof r.coupon_review_label==='string'&&r.coupon_review_label.length>0;
                    const inactive=r.intent==='lapsed_customers' && /^Show inactive customers for (30 days|90 days|3 months|6 months)$/.exec(prompt);
                    const contact=contactFilters?.get(prompt);
                    const label=r.intent==='invoice_payment_details'?invoiceLabel(r.invoice_payment_language,prompt):contact?contact:inactive?inactive[1]:couponReview?r.coupon_review_label:ending ? 'Phone ending in '+ending[1] : prompt;
                    const buyerFilter=['customer_segments','repeat_buyers','returning_customers'].includes(r.intent) &&
                        ['All repeat buyers','Bought on separate days','Same day only'].includes(prompt);
                    const repeatList=r.intent==='customer_segments' && /^List repeat buyers (?:today|yesterday|(?:this|last) (?:week|month|year))$/.test(prompt);
                    const mergeChoice=r.intent==='duplicate_products' && /^Keep SKU [\w.-]+$/.test(prompt);
                    const catalogFilter=r.intent==='incomplete_catalog' && r.gaps?.fields?.length>1 &&
                        /^Show products missing (?:product name|sku|selling price|purchase cost|product image)(?: (?:or|and) (?:product name|sku|selling price|purchase cost|product image))+$/.test(prompt);
                    const filterLabel=r.gaps?.match==='all'?'Match any field':'Match all fields';
                    $('<button type="button" dir="auto">').text(catalogFilter?filterLabel:label).appendTo(choices).on('click',()=>{
                        if(revision!==turn||conversation!==r.conversation_id||sending)return;
                        if((mergeChoice || catalogFilter) && r.catalog_branch!==String(PosnicPro.local.get('branch_id_set')))return;
                        if((profileSwitch||contact||cashierPicker) && r.scope?.branch_id!==String(PosnicPro.local.get('branch_id_set')))return;
                        if(creditMenu){
                            if(queue.length || editing || !choices[0].isConnected ||
                                r.credit_choice.branch!==String(PosnicPro.local.get('branch_id_set')))return;
                            choices.remove();
                            input.trigger('focus');
                            enqueue({text:prompt,cards:[]});renderQueue();drain();return;
                        }
                        if(quoteChoice){
                            if(queue.length || !choices[0].isConnected ||
                                r.scope?.branch_id!==String(PosnicPro.local.get('branch_id_set')))return;
                            choices.remove();
                            input.trigger('focus');
                            enqueue({text:prompt});renderQueue();drain();return;
                        }
                        if(profileSwitch || cashierPicker){
                            if(queue.length)return;
                            if(cashierPicker){
                                choices.remove();
                                input.trigger('focus');
                            }
                            enqueue({text:prompt});renderQueue();drain();return;
                        }
                        const returnChoice=r.intent==='clarification' && r.return_choice_branch &&
                            (r.pending_full_return===true || /^(?:Refund all items from receipt|Return all items from purchase) #[A-Za-z0-9_./-]{1,80}$/.test(prompt));
                        if(returnChoice && r.return_choice_branch!==String(PosnicPro.local.get('branch_id_set')))return;
                        if(receiptDay){
                            if(receiptDay.outlet!==String(PosnicPro.local.get('branch_id_set')) ||
                                !['Today','Yesterday','Hoy','Ayer','Hoje','Ontem'].includes(prompt) ||
                                queue.length)return;
                            choices.remove();
                            enqueue({text:prompt});renderQueue();drain();return;
                        }
                        const returnStep=r.intent==='purchase_return_review' && (
                            (r.pending_supplier_receipt && /^Return purchase [\w][\w./-]{0,78}[\w-]$/.test(prompt)) ||
                            (r.supplier_return_source && prompt==='Return all delivered items to supplier'));
                        if(returnStep && (r.pending_supplier_receipt || r.supplier_return_source.branch)!==String(PosnicPro.local.get('branch_id_set')))return;
                        input.val(r.intent==='invoice_payment_details'?label:prompt).trigger('input').trigger('focus');
                        if(returnChoice || returnStep || mergeChoice || catalogFilter || contact || inactive || buyerFilter || repeatList || couponReview || ending || r.intent==='invoice_payment_details' || r.purchase_return_choice || r.sales_grouping || r.intent==='earnings_choice'){choices.remove();composer.trigger('submit');}
                    });
                }
                if(cashierPicker && keyboardChoice && !input.val() && !queue.length && !panel.prop('hidden') &&
                    (document.activeElement===input[0] || document.activeElement===pending[0]))
                    choices.find('button').first().trigger('focus');
            }
            if(r.discount_choices){
                const choices=$('<div class="assist-record-actions">').appendTo(feed);
                for(const label of ['This sale only','Reusable coupon','Item defaults']){
                    $('<button type="button">').text(label).appendTo(choices).on('click',()=>{
                        if(revision!==turn||conversation!==r.conversation_id)return;
                        choices.remove();const scope={'This sale only':'this sale','Reusable coupon':'a coupon','Item defaults':'all catalog items'}[label];input.val('Apply '+r.discount_rate+'% discount to '+scope);composer.trigger('submit');
                    });
                }
            }
            if(r.restaurant_enable && r.intent==='help' && r.feature==='restaurant' && r.mode==='feature_guide' &&
                r.restaurant_enable===String(PosnicPro.local.get('branch_id_set')) &&
                typeof r.restaurant_review==='string' && /^[a-f0-9]{64}$/.test(r.restaurant_review)){
                const showResult=(answer,enabled=false)=>{
                    line(answer);
                    const result=feed.children('.assist-answer').last().addClass('assist-feature-result');
                    const links=$('<div class="assist-feature-links">').appendTo(result);
                    if(enabled){
                        recordLink(links,'#/settings/tableorder',i18n.t('lang_restaurant','Restaurant'));
                        recordLink(links,'#/kot',i18n.t('lang_kot_title','KOT - Kitchen Order'));
                    }else{
                        recordLink(links,'#/settings/modules',i18n.t('lang_features','Features'));
                        $('<button type="button" class="assist-inline-action">').attr('data-prompt',question)
                            .text(i18n.t('lang_reuse_question','Reuse question')).appendTo(links);
                    }
                    feed.scrollTop(feed[0].scrollHeight);
                };
                approvalButton(feed,'Enable Restaurant',revision,async button=>{
                    let saved;
                    try{
                        saved=await request('restaurant/enable',{review_outlet:r.restaurant_enable,
                            review_token:r.restaurant_review,conversation_id:r.conversation_id});
                    }catch(error){
                        if(revision!==turn)return;
                        button.remove();
                        showResult(error.status===403 ? error.message : i18n.t('lang_check_restaurant_in_features_if_it_is_off', 'Check Restaurant in Features. If it is off, request a new review.'));
                        return;
                    }
                    if(revision!==turn || String(PosnicPro.local.get('branch_id_set'))!==r.restaurant_enable)return;
                    button.remove();
                    if(saved?.enabled_outlet!==r.restaurant_enable || saved.feature!=='restaurant' ||
                        saved.intent!=='help' || saved.page!=='settings/tableorder'){
                        showResult('Open Features to verify Restaurant before using it.');
                        return;
                    }
                    const general=PosnicPro.features?._blob?.();
                    if(general){general.table_options=true;PosnicPro.local.set('general_settings',JSON.stringify(general));}
                    PosnicPro.local.set('table_options','enable');
                    $('#table_options').prop('checked',true);
                    PosnicPro.applyKotVisibility(true);
                    PosnicPro.settings?.applyModuleNav?.();
                    showResult(saved.answer,true);
                });
            }
            if(r.intent==='setup_required'){
                const actions=$('<div class="assist-record-actions assist-setup-actions">').appendTo(feed);
                if(r.setting==='inventory' && r.page==='settings/general')
                    recordLink(actions,'#/settings/general','Open Core Settings').on('click',()=>setOpen(false));
                if(r.setting==='timezone' && r.page==='branches')
                    recordLink(actions,'#/branches','Open Branches / Outlet').on('click',()=>setOpen(false));
                if(question)$('<button type="button" class="assist-inline-action">').attr('data-prompt',question)
                    .text(i18n.t('lang_reuse_question','Reuse question')).appendTo(actions);
            }
            const pages={'settings/modules':'Features','settings/tableorder':'Restaurant','settings/marketingmodule':'Marketing',kot:'KOT',items:'Items',onlineorders:'Online orders',customers:'Customers',quotes:'Quotations','sales/new':'New sale',sales:'Sales history',purchaseorders:'Purchase orders',suppliers:'Suppliers',inventorycounts:'Inventory counts','settings/taxmodule':'Tax settings'};
            if(r.page && Object.hasOwn(pages,r.page)){
                const label=pages[r.page];
                const table=r.page==='kot' && typeof r.kot_table==='string' && /^[\p{L}\p{M}\p{N}_ -]{1,120}$/u.test(r.kot_table) ? r.kot_table : '';
                const destination=table ? '#/kot/'+encodeURIComponent(table) : '#/'+r.page;
                const text=table ? (table==='TA'?'Open takeaway tickets':'Open table '+table) : 'Open '+label;
                recordLink(feed,destination,text).on('click',()=>setOpen(false));
            }
            if(orderStatus){
                const status=orderStatus;
                const watch=$('<button type="button" data-watch>').text(i18n.t('lang_watch_orders', 'Watch orders')).appendTo(feed);
                const once=$('<button type="button">').text(i18n.t('lang_refresh_orders', 'Refresh orders')).appendTo(feed);
                let sequence=0, polling=null, active=null;
                // A stopped timer can finish after its replacement. Only the
                // latest request for this card may update it or stop a watch.
                async function refresh(timer){
                    if(timer && (polling===timer||document.hidden))return;
                    const id=++sequence, opened=accessRevision;
                    if(timer)polling=timer;
                    const current=()=>{
                        if(id!==sequence || revision!==turn || opened!==accessRevision ||
                            panel.prop('hidden') || !status[0].isConnected || (timer && orderWatch!==timer))return false;
                        return currentChatSession();
                    };
                    try{
                        if(changingAccess)await changingAccess;
                        if(!current())return;
                        const update=await request('orders/status');
                        if(current())status.text(update.answer+' Checked '+new Date().toLocaleTimeString());
                    }catch(error){
                        if(!current())return;
                        if(active && active===orderWatch)stopWatch();
                        status.text(error.message);
                    }finally{
                        if(timer && polling===timer)polling=null;
                    }
                }
                watch.on('click',function(){
                    if(orderWatch){
                        const stopping=active===orderWatch;
                        stopWatch();
                        if(stopping)return;
                    }
                    watch.text(i18n.t('lang_stop_watching', 'Stop watching'));
                    const timer=setInterval(()=>refresh(timer),20000);
                    active=orderWatch=timer;
                    refresh(timer);
                });
                once.on('click',()=>refresh(null));
            }
            if(r.tool==='diagnose_printer')PosnicPro.assistPrinter.show(feed,r,()=>request('printer/sample',{}),()=>access.cloud && access.mode!=='read' && revision===turn);
            if(r.tool==='about' && document.getElementById('posnic_about_dialog') && PosnicPro.versionBadge?.show){
                $('<button type="button" class="assist-choose-file" data-assist-about>')
                    .text($('.posnic-about-link').first().text().trim()||i18n.t('lang_about_posnic','About Posnic'))
                    .on('click',function(){
                        const source=this;
                        $('#posnic_about_dialog').one('hidden.bs.modal',()=>{if(source.isConnected)source.focus();});
                        PosnicPro.versionBadge.show();
                    }).appendTo(feed);
            }
            // Reuse the dashboard's runtime and branding decision. Never take
            // an account URL from a chat message or follow it automatically.
            if(r.tool==='cloud_account'){
                const account=document.getElementById('posnic_account');
                const available=()=>account?.isConnected && account.closest('#posnic_account_item')?.style.display==='' &&
                    PosnicPro.authority.installationOwner(PosnicPro.local.get('usertype'));
                if(available())$('<button type="button" class="assist-choose-file" data-assist-account>')
                    .text(account.textContent.trim()).on('click',()=>{if(available())account.click();}).appendTo(feed);
            }
            if(r.tool==='support')$('<button type="button" class="assist-choose-file" data-assist-support>').append('<lang class="lang_help_feedback">Help &amp; feedback</lang>').appendTo(feed);
            if(['attach','photo','sheet','pdf'].includes(r.tool)){
                const actions=$('<div class="assist-file-actions">').appendTo(feed);
                $('<button type="button" class="assist-choose-file" data-do="attach">')
                    .append(icon('folder'),$('<lang class="lang_choose_file">Choose file</lang>'))
                    .appendTo(actions);
            }
            if(r.tool==='sheet'&&r.priceTemplate)$('<a download="item-prices.csv"><lang class="lang_download_price_csv_template">Download price CSV template</lang></a>').attr('href','data:text/csv;charset=utf-8,itemid%2Cselling_price%0D%0A').appendTo(feed);
            viewSavedRecord(r);
            if(r.stock_form){
                const box=$('<div class="assist-physical-form">').appendTo(feed);
                const title={damage:'Damaged stock',loss:'Stock loss',count:'Physical count'}[r.stock_form];
                $('<strong>').text(title).appendTo(box);
                const selected=$('<div role="status">').appendTo(box);
                const editor=$('<div class="assist-record-actions">');
                const quantityLabel=$('<label>').text(i18n.t('lang_quantity','Quantity')).appendTo(editor);
                const qty=$('<input type="number" step="0.001" max="999999.999" required aria-label="Quantity" data-t-aria-label="lang_quantity">')
                    .attr('min',r.stock_form==='count'?0:0.001).attr('placeholder',r.stock_form==='count'?'Counted total':'Quantity').appendTo(quantityLabel);
                const review=$('<button type="button" disabled>').text(i18n.t('lang_review_change', 'Review change')).appendTo(editor);
                let choice,checkOutlet;
                const find=searchItems(box,'',[],revision,(item,keyboard,sameOutlet)=>{
                    choice=item;
                    checkOutlet=sameOutlet;
                    const step=item.fractional?0.001:1;
                    qty.attr({step,min:r.stock_form==='count'?0:step});
                    selected.text(item.name+' · '+item.code+' · '+item.unit);
                    box.find('.assist-item-options').empty();
                    find.val(item.name);
                    review.prop('disabled',false);
                    qty.trigger('focus');
                },'physical-stock/search');
                find.on('input',()=>{choice=null;selected.empty();review.prop('disabled',true);});
                editor.appendTo(box);
                review.on('click',()=>{
                    if(!choice||revision!==turn)return;
                    if(!checkOutlet()){
                        choice=null;
                        selected.empty();
                        editor.remove();
                        return;
                    }
                    if(!qty[0].reportValidity())return;
                    const command={count:'Counted ',damage:'Record damage ',loss:'Record loss '}[r.stock_form];
                    box.remove();
                    const requestText=command+Number(qty.val())+' ';
                    send(requestText+'selected product',null,[],undefined,requestText+choice.name+' · '+choice.code,
                        undefined,undefined,undefined,selectedRoute(),{stockSelection:choice});
                });
                find.trigger('focus');
            }
            if(r.intent==='inventory_variance'||r.open_counts||r.manager===true)
                recordLink(feed,'#/inventorycounts','Open Stock Counts');
            if(r.pendingVariants){
                const draft=r.pendingVariants;
                const box=$('<form class="assist-variants" aria-label="Product variants" data-t-aria-label="lang_product_variants">').appendTo(feed);
                function field(label,hint,value){
                    const row=$('<label>').text(label).appendTo(box);
                    return $('<input type="text" maxlength="120">').attr('placeholder',hint).val(value||'').appendTo(row);
                }
                const product=field('Product name or SKU','Exact product name or SKU',draft.target).prop('required',true);
                const sizes=field('Sizes','S, M, L',draft.sizes?.join(', '));
                const colours=field('Colours','Red, Navy blue',draft.colours?.join(', '));
                const status=$('<small role="status">').appendTo(box);
                const review=$('<button type="submit" class="assist-inline-action">').text(i18n.t('lang_review_variants', 'Review variants')).appendTo(box);
                box.on('submit',event=>{
                    event.preventDefault();
                    if(revision!==turn || sending || changingAccess || !access.cloud || access.mode==='read' ||
                       String(PosnicPro.local.get('branch_id_set'))!==r.catalog_branch){
                        status.text(i18n.t('lang_reopen_the_request_in_the_original_outlet', 'Reopen the request in the original outlet with write access.'));return;
                    }
                    const name=product.val().trim(),size=sizes.val().trim(),colour=colours.val().trim();
                    if(!name || (!size&&!colour)){status.text(i18n.t('lang_enter_a_product_and_at_least_two_options', 'Enter a product and at least two options.'));return;}
                    const target=draft.sku && name===draft.target?'SKU '+name:name;
                    review.prop('disabled',true);
                    send('Create variants for '+target+(size?'; sizes: '+size:'')+(colour?'; colours: '+colour:''))
                        .finally(()=>{
                            review.prop('disabled',false);
                            if(revision===turn)feed.scrollTop(feed[0].scrollHeight);
                        });
                });
            }
            if(r.intent==='catalog_status' && /^[a-f0-9]{24}$/i.test(r.cancelled_review)){
                feed.find('[data-catalog-review]').filter(function(){
                    return this.dataset.catalogReview===r.cancelled_review;
                }).remove();
            }
            if(r.proposal){
                if(r.batch_size!==undefined && !batchReviews.has(r)){
                    line('The full product list could not be displayed. Request a new review before saving.');
                    return;
                }
                let approval=r.catalog_kind==='restore'?'Put back on sale':r.catalog_kind==='archive'?'Withdraw from sale':r.catalog_kind==='bundle'?'Create bundle':'Approve change';
                if(r.catalog_kind==='discount')approval='Apply item discount';
                if(r.catalog_kind==='variants')approval='Create '+r.presentation.rows.length+' variants';
                if(r.catalog_kind==='categorise')approval='Categorise '+r.assignmentCount+(r.assignmentCount===1?' product':' products');
                const merge=r.catalog_kind==='merge_items';
                const mergeRows=merge && r.presentation?.rows;
                if(merge){
                    const [from,to]=Array.isArray(mergeRows)?mergeRows:[];
                    if(r.intent!=='catalog_review' || !/^[a-f\d]{24}$/i.test(r.proposal) ||
                        !/^[a-f\d]{24}$/i.test(r.catalog_branch) ||
                        JSON.stringify(r.presentation?.columns)!==JSON.stringify(['SKU','Action','Before','After']) ||
                        ['presentations','batch_size','review_details','cash_review','sale_review','setting_review',
                         'kitchen_review','purchase_review','invoice_payment_review'].some(k=>r[k]!==undefined) ||
                        mergeRows?.length!==2 || ![from,to].every(row=>Array.isArray(row) && row.length===4 &&
                        typeof row[0]==='string' && row[0].trim() && Number.isSafeInteger(row[2]) && row[2]>=0 &&
                        Number.isSafeInteger(row[3])) || from[0].trim().toLowerCase()===to[0].trim().toLowerCase() || from[1]!=='Retire' || to[1]!=='Keep' ||
                        from[3]!==0 || from[2]+to[2]!==to[3] || r.catalog_branch!==String(PosnicPro.local.get('branch_id_set'))){
                        line('The product balances could not be verified. Request a new merge review in the original outlet.');
                        return;
                    }
                    approval='Merge products';
                }
                if(r.catalog_kind==='barcodes')approval='Assign '+r.presentation.rows.length+(r.presentation.rows.length===1?' barcode':' barcodes');
                if(r.catalog_kind==='coupon_retire')approval='Disable '+r.presentation.rows.length+' expired '+(r.presentation.rows.length===1?'coupon':'coupons');
                if(['budget_coupon','clearance_coupon','weekend_coupon','quantity_coupon','seasonal_coupon','customer_coupon'].includes(r.catalog_kind))approval='Create coupon';
                if(r.catalog_kind==='loyalty_program')approval='Activate rewards';
                if(r.catalog_kind==='customer_group')approval='Create customer group';
                if(r.catalog_kind==='group_pricing')approval='Create price list';
                if(r.catalog_kind==='customer_contact')approval='Update contact';
                if(r.catalog_kind==='customer')approval='Add customer';
                if(r.catalog_kind==='category')approval='Create category';
                const batch=batchReviews.get(r);
                const priceBatch=['category_prices','margin_prices','cost_prices'].includes(r.catalog_kind);
                if(priceBatch){
                    const count=r.presentation.rows.filter(row=>row[2]!==row[3]).length;
                    approval=count===1?'Approve 1 price change':'Approve all '+count+' price changes';
                }
                const review=$('<div class="assist-catalog-decision" role="group" aria-label="Review changes" data-t-aria-label="lang_review_changes">').appendTo(approvalView?.card||feed);
                review.attr('data-catalog-review',r.proposal);
                if(['create','price','cost'].includes(r.catalog_kind) && /^[a-f0-9]{24}$/i.test(r.supersedes)){
                    feed.find('[data-catalog-review]').filter(function(){
                        return this.dataset.catalogReview===r.supersedes;
                    }).each(function(){
                        // Cost tables have standalone controls, while selling prices use a card.
                        const card=$(this).closest('.assist-approval-card');
                        (card.length?card:$(this)).remove();
                    });
                }
                if(r.catalog_kind==='quantity_coupon'){
                    if(/^[a-f0-9]{24}$/i.test(r.supersedes)){
                        feed.find('[data-quantity-review]').filter(function(){
                            return this.dataset.quantityReview===r.supersedes;
                        }).remove();
                    }
                    review.attr('data-quantity-review',r.proposal);
                }
                const notice=$('<div role="status" class="assist-decision-status">').appendTo(review);
                const route='reviews/'+encodeURIComponent(r.proposal);
                const lock=busy=>{
                    review.attr('aria-busy',String(busy));
                    review.find('button').prop('disabled',busy);
                    primary.attr('aria-busy',String(busy));
                    if(!busy)refreshApprovalButtons();
                };
                const primary=approvalButton(review,approval,revision,async ()=>{
                    lock(true);
                    notice.text('Saving…');
                    const filter=batch?.find('.assist-report-filter input,.assist-review-filter button');
                    filter?.prop('disabled',true);
                    let saved;
                    try{
                        const approvalBody=r.catalog_kind==='bundle'?
                            {review_id:r.proposal,catalog_branch:r.catalog_branch,bundle_review:r.presentation}:
                            merge?{review_id:r.proposal,catalog_branch:r.catalog_branch,merge_rows:mergeRows}:
                            availabilityChange?{review_id:r.proposal,catalog_branch:r.catalog_branch,availability_review:r.availability_review}:
                            approvalView?{review_id:r.proposal}:{};
                        saved=await request(route+'/confirm',approvalBody);
                        if(r.catalog_kind==='bundle' && (saved?.confirmed_review!==r.proposal ||
                            saved.catalog_branch!==r.catalog_branch || saved.intent!=='catalog_saved' ||
                            saved.catalog_kind!=='bundle' || !saved.answer?.trim()))
                            throw new Error('Unverified bundle result');
                        if(['archive','restore'].includes(r.catalog_kind) &&
                            (saved?.confirmed_review!==r.proposal || saved.catalog_branch!==r.catalog_branch ||
                             saved.intent!=='catalog_saved' || saved.catalog_kind!==r.catalog_kind || !saved.answer?.trim() ||
                             saved.itemId!==r.availability_review.itemId || saved.available_for_sale!==(r.catalog_kind==='restore')))
                            throw new Error('Unverified availability result');
                        if(merge){
                            const result=saved?.outcome;
                            if(saved?.confirmed_review!==r.proposal || saved.catalog_branch!==r.catalog_branch ||
                                saved.intent!=='catalog_saved' || saved.catalog_kind!=='merge_items' || !saved.answer?.trim() ||
                                result?.saved!==2 || !Array.isArray(result.skipped) || result.skipped.length ||
                                !Array.isArray(result.verified) || result.verified.length!==2 ||
                                !mergeRows.every(([sku,,before,after],i)=>result.verified[i]?.sku===sku &&
                                    result.verified[i].before===before && result.verified[i].after===after))
                                throw new Error('Unverified merge result');
                        }
                        if(approvalView && !availabilityChange){
                            const existing=r.catalog_kind==='create' && saved.intent==='catalog_existing' &&
                                (!saved.catalog_kind || saved.catalog_kind==='create');
                            const applied=saved.intent==='catalog_saved' && saved.catalog_kind===r.catalog_kind;
                            const restrictedCreate=applied && r.catalog_kind==='create' &&
                                saved.record_link_restricted===true && !Object.hasOwn(saved,'itemId');
                            const contact=r.catalog_kind==='customer_contact';
                            const id=contact?saved.customerId:r.catalog_kind==='category'?saved.categoryId:saved.itemId;
                            if(saved.confirmed_review!==r.proposal || saved.catalog_branch!==r.catalog_branch ||
                                (!existing&&!applied) || !saved.answer?.trim() ||
                                (contact && id!==r.review_details.customerId) ||
                                (r.catalog_kind!=='customer' && !restrictedCreate && !/^[a-f0-9]{24}$/i.test(id)))
                                throw new Error('Unverified save response');
                        }
                    }
                    catch(error){
                        if(revision!==turn)return;
                        notice.text(error.message);
                        if([400,409].includes(error.status)){
                            approvalView?.state('closed','Check record');
                            review.find('button').remove();
                            if(approvalView)notice.attr('tabindex','-1').trigger('focus');
                            lock(false);
                        }
                        else {
                            primary.attr('data-pending-change','');
                            if(!error.status||error.status===408||error.status>=500){
                                review.find('button').not(primary).remove();
                                review.find('.assist-batch-scope').remove();
                                approvalView?.state('uncertain','Check save');
                                const customer=r.catalog_kind==='customer';
                                notice.text(customer
                                    ? 'The save was interrupted. Retry this review to finish adding the customer or retrieve the saved record.'
                                    : 'Save status unknown. Retry this review to check the result.');
                                primary.text(customer?'Retry customer save':'Retry save');
                            }
                            lock(false);
                            if(approvalView&&document.activeElement===document.body)
                                primary.trigger('focus');
                        }
                        return;
                    }
                    finally{filter?.prop('disabled',false);}
                    if(revision!==turn)return;
                    review.remove();
                    if(approvalView)approvalView.finish(saved);
                    else line(saved.answer);
                    if(saved.catalog_kind==='customer_group' && saved.requestedRate){
                        const groupActions=$('<div class="assist-record-actions">').appendTo(feed);
                        $('<button type="button">').text('Review '+saved.requestedRate+'% for '+saved.groupName).appendTo(groupActions).on('click',function(){
                            if(revision!==turn||sending||changingAccess||access.mode==='read'||!access.cloud)return;
                            groupActions.remove();
                            send('Give '+saved.groupName+' customers '+saved.requestedRate+'% off',null,[],null,null,saved.groupId);
                        });
                    }
                    if(saved.catalog_kind==='group_pricing' && window.PosnicPro?.sales){
                        const sales=window.PosnicPro.sales;
                        sales._priceListsAt=0;
                        sales._loadPriceLists?.();
                    }
                    if(saved.intent==='catalog_partial' && saved.presentation){
                        const report=businessReport(saved.presentation,{branch_id:saved.catalog_branch},true);
                        if(report)reportWorkspaceButtons([report]);
                    }else if(saved.catalog_kind==='variants' && saved.presentation)businessReport(saved.presentation,null,true);
                    if(!approvalView)viewSavedRecord(saved);
                    feed.scrollTop(feed[0].scrollHeight);
                    if(approvalView && approvalView.card.outerHeight()+12<=feed[0].clientHeight)approvalView.reveal();
                });
                if(batch && r.batch_size!==1){
                    const search=batch.find('.assist-report-filter input');
                    const all=batch.find('.assist-review-filter button').first();
                    batch.addClass('assist-batch-preview');
                    if(priceBatch)batch.addClass('assist-price-preview');
                    const summary=$('<div class="assist-batch-scope">').prependTo(review);
                    const status=$('<span role="status">').appendTo(summary);
                    const reset=$('<button type="button" class="assist-batch-reset">').text(i18n.t('lang_show_all_products', 'Show all products')).appendTo(summary);
                    const total=r.presentation.rows.length;
                    const count=priceBatch?r.presentation.rows.filter(row=>row[2]!==row[3]).length:
                        r.presentation.proposedCount??total;
                    const sync=()=>{
                        if(!summary[0].isConnected || !review[0].isConnected || !primary[0].isConnected)return;
                        const active=!!String(search.val()||'').trim() || (all.length>0 && all.attr('aria-pressed')!=='true');
                        primary[0].toggleAttribute('data-filtered-batch',active);
                        reset.toggle(active);
                        batch.toggleClass('assist-batch-filtered',active);
                        status.text(active?'Filters only change the preview. Show all '+total+' products before approval.':
                            'Approval covers '+count+' of '+total+' products across all pages.');
                        refreshApprovalButtons();
                    };
                    search.on('input',sync);
                    reset.on('click',()=>{
                        search.val('');
                        if(all.length)all.trigger('click');
                        else search.trigger('input');
                        search.trigger('focus');
                        batch[0].scrollIntoView({block:'start'});
                    });
                    sync();
                }
                async function discard(edit){
                    if(revision!==turn||review.attr('aria-busy')==='true')return;
                    lock(true);
                    notice.text('Cancelling review…');
                    try{
                        const result=await request(route+'/cancel',{});
                        if(revision!==turn)return;
                        if(result.state!=='cancelled')throw new Error('Cancellation could not be verified. Check the record.');
                        review.find('button').remove();
                        review.find('.assist-batch-scope').remove();
                        approvalView?.state('closed','Cancelled');
                        notice.text(result.answer);
                        if(edit){
                            const field=$('<textarea rows="2" maxlength="1000" aria-label="Revised request" data-t-aria-label="lang_revised_request">').val(r.catalog_kind==='create' && r.edit_request ? r.edit_request : question).appendTo(review);
                            const revise=$('<button type="button" class="assist-revise">').text(i18n.t('lang_send_revision', 'Send revision')).appendTo(review);
                            field.on('input',()=>revise.prop('disabled',!field.val().trim()));
                            revise.on('click',()=>{
                                const text=field.val().trim();
                                if(!text||revision!==turn)return;
                                review.remove();
                                enqueue({priority:true,text});renderQueue();drain();
                            });
                            $('<button type="button">').text(i18n.t('lang_discard_edit', 'Discard edit')).appendTo(review).on('click',()=>{
                                field.remove();review.find('button').remove();input.trigger('focus');
                            });
                            field.trigger('focus');
                        }else input.trigger('focus');
                    }catch(error){
                        notice.text(error.message);
                        if([400,409].includes(error.status))review.find('button').remove();
                        else {
                            if(!error.status||error.status===408||error.status>=500){
                                primary.remove();
                                notice.text(i18n.t('lang_cancellation_not_verified_retry_before_sta', 'Cancellation not verified. Retry before starting a new review.'));
                                review.find('[data-discard-review]').text(i18n.t('lang_retry_cancellation', 'Retry cancellation'));
                            }
                            lock(false);
                        }
                    }finally{
                        review.attr('aria-busy','false');
                        if(revision===turn)feed.scrollTop(feed[0].scrollHeight);
                    }
                }
                if(!attachment&&!label&&!groupId&&question)
                    $('<button type="button" data-revise-review>').text(i18n.t('lang_edit_request', 'Edit request')).appendTo(review).on('click',()=>discard(true));
                $('<button type="button" data-discard-review>').text(i18n.t('lang_cancel_title', 'Cancel')).appendTo(review).on('click',()=>discard(false));
            }
            if(r.supplier_picker){
                const {version,choices}=r.supplier_picker;
                if(version!==1 || r.intent!=='purchase_line' || r.purchase_review || r.purchase_picker ||
                    !Array.isArray(choices) || !choices.length || choices.length>12 ||
                    choices.some(c=>typeof c?.name!=='string' || !c.name.trim() || c.name.length>160 ||
                        typeof c.id!=='string' || !/^[a-f0-9]{24}$/.test(c.id)) ||
                    new Set(choices.map(c=>c.id)).size!==choices.length ||
                    new Set(choices.map(c=>c.name.trim().toLowerCase())).size!==choices.length){
                    line('Check the supplier in New Purchase before continuing.');
                    return;
                }
                const host=$('<div class="assist-supplier-choices" role="group">')
                    .attr('aria-label',i18n.t('lang_choose_a_supplier','Choose a supplier')).appendTo(feed);
                for(const {id,name} of choices){
                    $('<button type="button" class="assist-inline-action">').text(name).appendTo(host).on('click',()=>{
                        if(revision!==turn || sending || !host[0].isConnected)return;
                        host.remove();
                        send(question,null,[],null,name,null,true,null,route,{supplierSelection:{id,name}});
                    });
                }
            }
            if(r.purchase_picker){
                const picker=r.purchase_picker;
                const host=$('<div class="assist-record-actions assist-purchase-choices">').appendTo(feed);
                searchItems(host,picker.query,picker.choices,revision,(item,keyboard)=>{
                    if(sending || !host[0].isConnected)return;
                    host.remove();
                    const lines=picker.lines || [{qty:picker.quantity,item:item.id,cost:picker.cost}];
                    const command=lines.map((row,index)=>row.qty+' x '+(index===(picker.index??0)?item.id:row.item)+(row.cost==null?'':' @ '+row.cost)).join('\n');
                    send('Buy '+command,null,[],null,'Choose '+item.name+' for purchase',null,keyboard,null,route,
                        {purchaseSupplier:r.pending_supplier,purchaseCurrency:picker.currency});
                },'purchases/search',null,r.pending_supplier).trigger('focus').trigger('select');
            }
            if(r.purchase_return_token){
                const editLink=feed.find('a').filter(function(){return this.getAttribute('href')===r.link;}).last();
                approvalButton(feed,'Confirm supplier return',revision,async button=>{
                    editLink.prop('hidden',true);
                    const outcome=await confirmReviewed(button,r.purchase_return_token,'purchase_return',r.purchase_action_id,r.link.split('/')[2],()=>revision===turn,saved=>{
                        button.remove();
                        line('Supplier return recorded.');
                        const link=recordLink($('<div class="assist-record-actions">').appendTo(feed),
                            '#/returnreceivingreport/'+saved.output.purchase_id+'/details','View return details');
                        revealReceiptAction(link[0]);
                    });
                    if(outcome==='rate-limited')editLink.prop('hidden',false);
                    else editLink.remove();
                });
            }
            if(r.invoice_payment_review)invoicePaymentCard(r,revision);
            if(r.invoice_review){
                const booked=r.intent==='order_invoice_review';
                const view=r.conversion, branch=()=>String(PosnicPro.local.get('branch_id_set'));
                if(!view || view.kind!==(booked?'order':'quote') || view.branch_id!==branch() ||
                    !view.number || !Number.isFinite(view.total) || !Number.isFinite(view.tax) ||
                    !Array.isArray(view.rows) || !view.rows.length || (booked &&
                    JSON.stringify(view.rows)!==JSON.stringify(r.presentation?.rows))){
                    line('The invoice review is incomplete. Check the source and outlet.');
                    return;
                }
                if(!booked){
                    const card=$('<div class="assist-approval-card" role="group" aria-label="Quotation details" data-t-aria-label="lang_quotation_details">').appendTo(feed);
                    $('<strong>').text(view.number+' · Draft invoice').appendTo(card);
                    for(const [name,qty,price] of view.rows)
                        $('<div>').text(name+' · '+qty+' × '+price).appendTo(card);
                    $('<strong>').text('Total '+view.total.toFixed(2)+' · Tax '+view.tax.toFixed(2)).appendTo(card);
                }
                const check=$('<div role="status" hidden>').appendTo(feed);
                const controls=$('<div class="assist-record-actions assist-conversion-actions">').appendTo(feed);
                const confirm=approvalButton(controls,booked?'Issue invoice':'Create draft invoice',revision,async button=>{
                    if(branch()!==view.branch_id)throw new Error('Return to the original outlet to check this invoice.');
                    cancel.remove();
                    check.prop('hidden',true).empty();
                    button.text('Checking invoice…');
                    let saved;
                    try{
                        saved=await request('quotes/invoice',{token:r.invoice_review,conversion:view});
                        const receipt=saved?.conversion_receipt;
                        if(!receipt || receipt.kind!==view.kind || receipt.source_id!==view.source_id ||
                            receipt.branch_id!==view.branch_id || receipt.total!==view.total || receipt.tax!==view.tax ||
                            receipt.id!==saved.id || !/^[a-f0-9]{24}$/i.test(saved.id) || !saved.invoice_id)
                            throw new Error('Unverified invoice');
                    }catch(error){
                        if([400,403,404,409].includes(error.status)){
                            controls.remove();
                            if(revision===turn)line(error.message);
                            return;
                        }
                        if(revision!==turn || !button[0].isConnected)return;
                        check.prop('hidden',false).text(i18n.t('lang_invoice_unverified_retry_the_same_review_b', 'Invoice unverified. Retry the same review before creating another invoice.'));
                        button.text(i18n.t('lang_retry_invoice', 'Retry invoice')).attr('data-pending-change','');
                        refreshApprovalButtons();
                        revealReceiptAction(controls[0]);
                        return;
                    }
                    if(revision!==turn || branch()!==view.branch_id)return;
                    check.remove();
                    controls.remove();
                    line(saved.existing?'Invoice already created.':booked?'Invoice issued for the existing order.':'Draft invoice created.');
                    recordLink(feed,'#/invoices/'+encodeURIComponent(saved.id),'Open invoice '+saved.invoice_id);
                    feed.scrollTop(feed[0].scrollHeight);
                });
                const cancel=$('<button type="button">').text(i18n.t('lang_cancel_title', 'Cancel')).appendTo(controls).on('click',()=>{
                    if(revision!==turn || confirm.prop('disabled'))return;
                    controls.remove();
                    line('Invoice review dismissed. No invoice requested.');
                });
            }
            if(r.invoice_id && r.intent==='invoice_lookup')
                recordLink(feed,'#/invoices/'+encodeURIComponent(r.invoice_id),'Open invoice');
            if(r.sale_review){
                const controls=$('<div class="assist-record-actions">').appendTo(feed);
                const save=approvalButton(controls,'Approve quotation',revision,async button=>{
                    return await confirmReviewed(button,r.sale_review,'sale_draft',r.quotation_draft_id,undefined,()=>revision===turn,saved=>{
                        controls.remove();
                        quotationResult(saved.output.quotation);
                    });
                });
                dismissibleDraft(save,revision,r.quotation_draft_id,'sale_draft',r.sale_review);
            }
            if(r.intent==='purchase_budget' && r.budget_review)budgetEditor(r,revision,pending);
            if(r.action?.type==='stock_count'){
                approvalButton(feed,r.action.label,revision,async()=>{
                    const draft=await request('actions/draft',{type:'stock_count'});
                    if(revision!==turn)return;
                    const view=worksheetView(draft?.payload?.items);
                    if(!view || !businessReport(view,r.scope,true))return line('Worksheet details could not be verified.');
                    const actions=$('<div class="assist-record-actions">').appendTo(feed);
                    approvalButton(actions,'Save worksheet',revision,async button=>{
                        return await confirmReviewed(button,draft.token,'stock_count',draft.id,draft.payload.items.length,()=>revision===turn,saved=>{
                            actions.remove();
                            const count=saved.output.stock_count.item_count;
                            line('Worksheet saved for '+count+(count===1?' product.':' products.'));
                            recordLink(feed,'#/inventorycounts','Open Stock Counts');
                            feed.scrollTop(feed[0].scrollHeight);
                        });
                    });
                    feed.scrollTop(feed[0].scrollHeight);
                });
            } else if(r.action?.type==='purchase_order' && (!r.action.source || ['low_stock','demand'].includes(r.action.source))){
                const action=r.action;
                const selection=filteredReports.get(r);
                const search=selection?.card.find('input[type=search]');
                const label=action.label||'Review purchase orders';
                const review=approvalButton(feed,label,revision,async()=>{
                    const indices=selection?.indices();
                    const ids=indices?.map(i=>action.item_ids?.[i]);
                    if(action.source==='demand' && (!ids?.length || ids.some(id=>!id)))
                        throw new Error('Refresh the reorder report and select products to review.');
                    search?.prop('disabled',true);
                    try{
                        await reviewPurchases(action,r.scope,revision,ids,search?.length ? ()=>{
                            review.attr('data-pending-change','');
                            search.prop('disabled',false).trigger('focus').trigger('select');
                            refreshApprovalButtons();
                        } : undefined);
                    }
                    catch(error){search?.prop('disabled',false);throw error;}
                });
                search?.on('input',()=>{
                    const count=selection.indices().length;
                    review.text(search.val().trim() ? (count?'Review '+count+' matching product'+(count===1?'':'s'):'No matching products') : label);
                    if(count)review.removeAttr('data-filtered-batch');
                    else review.attr('data-filtered-batch','');
                    refreshApprovalButtons();
                });
            } else if(r.action && access.cloud && access.mode!=='read'){
                $('<button type="button" class="assist-choose-file">').text(r.action.label).appendTo(feed).on('click',()=>{
                    if(revision!==turn || !access.cloud || access.mode==='read')return;
                    PosnicPro.askposnic.bind();
                    PosnicPro.askposnic.prepareAction(r.action.type);
                });
            }
            feedback(r.exchange_id);
            feed.scrollTop(feed[0].scrollHeight);
            // Use the same item table and return-to-payment control as the review button.
            if(reviewItems?.length){
                pending.remove();
                reviewItems.trigger('click');
            }
            const details=pending.nextAll('.assist-price-setup').first()[0];
            if(details){
                pending.remove();
                const gap=details.getBoundingClientRect().top-feed[0].getBoundingClientRect().top;
                if(gap<10)feed[0].scrollTop+=gap-10;
            }
            if(r.purchase_picker || r.basket_picker){
                // Remove the progress row before measuring the final scroll position.
                pending.remove();
                const picker=feed.find('.assist-purchase-choices,.assist-basket-choices').last()[0];
                if(picker){
                    const box=feed[0].getBoundingClientRect();
                    const first=$(picker).prevAll('.assist-answer').first()[0] || picker;
                    const gap=picker.getBoundingClientRect().top-first.getBoundingClientRect().top;
                    const context=Math.min(gap+8,Math.max(0,box.height-120));
                    feed[0].scrollTop+=Math.min(0,picker.getBoundingClientRect().top-box.top-context);
                }
            }
            if(r.expense_review){
                const expense=pending.nextAll('.assist-expense-card').first()[0];
                if(expense){
                    pending.remove();
                    const gap=expense.getBoundingClientRect().top-feed[0].getBoundingClientRect().top;
                    if(gap<10)feed[0].scrollTop+=gap-10;
                }
            }
            if(r.invoice_payment_review){
                const card=pending.nextAll('.assist-collection').first()[0];
                pending.remove();
                if(card)card.scrollIntoView({block:'start',behavior:'instant'});
            }
            if(approvalView){
                pending.remove();
                approvalView.reveal();
            }
            // Keep the summary in view when a report fills more than one screen.
            if (pending.nextAll('.assist-business-report').length) {
                const start = pending.next()[0];
                pending.remove();
                const offset = start.getBoundingClientRect().top - feed[0].getBoundingClientRect().top - 42;
                if (offset < 0) feed[0].scrollTop += offset;
                // Show the primary action with the review when both fit. Long
                // orders still open at the first line for full inspection.
                const report = $(start).nextAll('.assist-business-report').first()[0] ||
                    (start.matches('.assist-business-report') ? start : null);
                const approval = report && $(report).nextAll('button[data-pending-change], .assist-catalog-decision, .assist-record-actions:has(button[data-pending-change])').first()[0];
                if (approval) {
                    const bounds=feed[0].getBoundingClientRect();
                    const end=approval.getBoundingClientRect().bottom+6;
                    if (end-report.getBoundingClientRect().top<=feed[0].clientHeight && end>bounds.bottom)
                        feed[0].scrollTop+=Math.ceil(end-bounds.bottom);
                }
            }
        }catch(err){
            if(err?.status===403 && revision===turn && currentChatSession())await refreshOpenReports(null,revision);
            if(revision===turn && currentChatSession()){
                queuePaused=queue.length>0;
                const notice=line((err.itemPicker?'Choose the item for '+err.itemPicker.quantity+' × '+err.itemPicker.query+'.':err.message)+(queuePaused?' Review the waiting messages before resuming the queue.':''));
                if(selection && salePicker===selection){
                    salePicker=null;
                    if(err.status===400 || err.itemPicker){
                        itemPicker($('<div>').appendTo(feed),err.itemPicker||selection.picker,revision);
                    }else if(err.status===403 || err.status===409)selection.cart?.dismiss();
                    renderQueue();
                    feed.scrollTop(feed[0].scrollHeight);
                    return;
                }
                const canRevise=err.requestRoute==='ask'&&[429,503].includes(err.status)&&!label&&!local&&!cashReview;
                if((err.status===400||canRevise)&&!attachment){
                    const correction=$('<div class="assist-correction">').appendTo(feed);
                    if(canRevise){
                        notice.addClass('assist-refusal');
                        correction.addClass('assist-revise');
                    }
                    const throttled=retryDelay(err)>0;
                    const readyAt=throttled?Date.now()+err.retrySeconds*1000:0;
                    if(err.itemPicker)itemPicker(correction,err.itemPicker,revision);
                    const edit=$('<button type="button" class="assist-inline-action">'+icon('edit')+'<lang class="lang_edit_request">Edit request</lang></button>').appendTo(correction);
                    edit.on('click',()=>{
                        edit.prop('hidden',true);
                        const editor=$('<div class="assist-revision">').appendTo(correction);
                        const label=$('<label><lang class="lang_correct_request">Correct request</lang></label>').appendTo(editor);
                        const field=$('<textarea rows="3" maxlength="1000" required>').val(question).appendTo(label);
                        const controls=$('<div class="assist-edit-actions">').appendTo(editor);
                        const submit=$('<button type="button">').appendTo(controls).on('click',()=>{
                            const text=field.val().trim();
                            if(!text||text.length>1000||revision!==turn||Date.now()<readyAt)return;
                            correction.remove();enqueue({priority:true,text});renderQueue();drain();
                            input.trigger('focus');
                        });
                        const cancel=()=>{
                            editor.remove();edit.prop('hidden',false).trigger('focus');
                        };
                        $('<button type="button">').text(i18n.t('lang_cancel_title', 'Cancel')).appendTo(controls).on('click',cancel);
                        editor.on('keydown',event=>{
                            if(event.originalEvent?.isComposing)return;
                            if(event.key==='Escape'){
                                event.preventDefault();event.stopPropagation();cancel();
                            }else if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)&&event.target===field[0]){
                                event.preventDefault();event.stopPropagation();
                                if(!submit.prop('disabled'))submit.trigger('click');
                            }
                        });
                        const validate=()=>submit.prop('disabled',Date.now()<readyAt||!field.val().trim()||field.val().trim().length>1000);
                        field.on('input',validate);
                        const refresh=()=>{
                            if(!submit[0].isConnected||revision!==turn)return;
                            const seconds=Math.max(0,Math.ceil((readyAt-Date.now())/1000));
                            submit.text(seconds?'Retry in '+seconds+'s':throttled?'Send request':i18n.t('lang_send_correction','Send correction'));
                            validate();
                            if(seconds)setTimeout(refresh,Math.min(1000,Math.max(1,readyAt-Date.now())));
                        };
                        refresh();
                        field.trigger('focus');
                        controls[0].scrollIntoView({block:'nearest'});
                    });
                }
                renderQueue();
                feed.scrollTop(feed[0].scrollHeight);
                if(!access.cloud&&/Cloud/.test(err.message))$('<a href="https://www.posnic.com/cloud" target="_blank" rel="noopener noreferrer"><lang class="lang_explore_cloud">Explore Cloud</lang></a>').appendTo(feed);
            }
        }
        finally{
            clearInterval(elapsedTimer);
            if(keyboardChoice && document.activeElement===pending[0] && revision===turn)input.trigger('focus');
            pending.remove();if(revision===turn){
                sending=false;composer.removeAttr('aria-busy');
                pendingCash?.offerReturn();
                drain();
            }}
    }
    $(document).on('posnic:till-locked',clearSession);
    $(window).on('hashchange',visible).on('storage',e=>{
        const key=e.originalEvent.key;
        if([null,'posnic_jwt_token','username','userid'].includes(key))clearSession();
        if([null,'general_settings','branch_id_set'].includes(key))visible();
    }).on('pagehide',()=>capture?.abort());
    $(document).ajaxComplete(visible);reset();visible();
});
