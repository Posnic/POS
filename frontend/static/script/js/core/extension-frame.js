/* A signed extension's presentation runs in an opaque-origin frame. The
 * parent owns authentication, URLs and command transport; no session token,
 * Node API or privileged DOM reference is sent to the extension. */
(function (host) {
  "use strict";
  var methods = new Set([
    "bootstrap",
    "closeWorkspace",
    "openSale",
    "state",
    "catalogue",
    "command",
    "recover",
    "receipt",
    "productLabel",
    "sales",
    "salesReport",
    "exportReport",
    "connector",
    "document",
    "invoiceDocument",
    "download",
    "productMeasurements",
  ]);
  function mount(options) {
    var container = options.container,
      view = options.view;
    if (
      !container ||
      typeof options.request !== "function" ||
      !/^[a-z][a-z0-9.-]{2,99}$/.test(options.extensionId || "") ||
      !view ||
      ["html", "css", "script"].some(function (key) {
        return typeof view[key] !== "string" || view[key].length > 1024 * 1024;
      })
    )
      throw new Error("Invalid extension page");
    var frame = document.createElement("iframe");
    var channel = new MessageChannel(),
      port = channel.port1;
    var closed = false,
      pending = new Set();
    var nonce = crypto.randomUUID().replace(/-/g, "");
    frame.title = options.title || "Extension";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.style.cssText = "width:100%;min-height:420px;border:0;display:block";
    function resizeFrame() {
      if (!closed) {
        frame.style.minHeight = options.presentation === "compact" ? "0" : "420px";
        frame.style.height = (options.presentation === "compact" ? Math.min(480, window.innerHeight * 0.78) : Math.max(420, window.innerHeight - frame.getBoundingClientRect().top - 12)) + "px";
      }
    }
    window.addEventListener("resize", resizeFrame);
    function reply(value) {
      if (!closed) port.postMessage(value);
    }
    port.onmessage = async function (event) {
      var message = event.data;
      if (
        closed ||
        !message ||
        typeof message !== "object" ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(message.id || "") ||
        pending.has(message.id)
      )
        return;
      try {
        if (
          !methods.has(message.method) ||
          pending.size >= 8 ||
          new TextEncoder().encode(JSON.stringify(message)).length > (["connector", "document", "invoiceDocument", "download"].includes(message.method) ? 4 * 1024 * 1024 : 65536)
        )
          throw new Error("Unsupported extension request");
        pending.add(message.id);
        var result = await options.request(message.method, message.input || {});
        reply({ id: message.id, ok: true, result: result });
      } catch (error) {
        reply({
          id: message.id,
          ok: false,
          error: {
            ...(message.method === 'connector' && error.outcomeUnknown === true ? { outcomeUnknown: true } : {}),
            code:
              typeof error.code === "string"
                ? error.code
                : "EXTENSION_REQUEST_FAILED",
            message: String(
              error.message || "The request could not be completed.",
            ).slice(0, 500),
          },
        });
      } finally {
        pending.delete(message.id);
      }
    };
    port.start();
    frame.addEventListener(
      "load",
      function () {
        if (!closed)
          frame.contentWindow.postMessage(
            {
              type: "posnic-extension-connect",
              extensionId: options.extensionId,
              ...(options.searchDestination && { searchDestination: options.searchDestination }),
            },
            "*",
            [channel.port2],
          );
      },
      { once: true },
    );
    var policy =
      "default-src 'none'; script-src 'nonce-" +
      nonce +
      "'; style-src 'nonce-" +
      nonce +
      "'; img-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
    frame.srcdoc =
      '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<meta http-equiv="Content-Security-Policy" content="' +
      policy.replace(/"/g, "&quot;") +
      '">' +
      '<style nonce="' +
      nonce +
      '">' +
      view.css.replace(/<\/style/gi, "<\\/style") +
      '</style></head><body' + (options.presentation === 'compact' ? ' class="compact-checkout"' : '') + '>' +
      view.html +
      '<script nonce="' +
      nonce +
      '">' +
      view.script.replace(/<\/script/gi, "<\\/script") +
      "</script></body></html>";
    container.replaceChildren(frame);
    resizeFrame();
    return {
      frame: frame,
      destroy: function () {
        closed = true;
        window.removeEventListener("resize", resizeFrame);
        port.close();
        channel.port2.close();
        pending.clear();
        frame.remove();
      },
    };
  }
  function sanitizeDocument(html) {
    if (typeof html !== 'string' || html.length > 2 * 1024 * 1024) throw Error('Document is too large.');
    var template=document.createElement('template');template.innerHTML=html;
    var tags=new Set(['STYLE','ARTICLE','SECTION','DIV','SPAN','P','BR','B','STRONG','I','EM','TABLE','THEAD','TBODY','TFOOT','TR','TD','TH','COLGROUP','COL','IMG','H1','H2','H3','HR']);
    var attrs=new Set(['class','style','width','height','colspan','rowspan','align','valign','border','cellpadding','cellspacing','alt']);
    template.content.querySelectorAll('*').forEach(function(node){
      if(!tags.has(node.tagName)){node.remove();return;}
      Array.from(node.attributes).forEach(function(attr){
        if(attr.name==='data-receipt-design'&&/^(58|80|112|a4|a5|letter)$/.test(attr.value))return;
        if(attr.name==='src'&&node.tagName==='IMG'&&/^data:image\/(?:png|jpeg|gif|webp);base64,[a-zA-Z0-9+/=\s]+$/.test(attr.value))return;
        if(!attrs.has(attr.name))node.removeAttribute(attr.name);
      });
    });
    return template.innerHTML;
  }
  // A preview can close while the desktop spooler is still processing the job.
  var pendingLabels = new Set();
  function showDocument(value) {
    var shipment = value.printPurpose === 'shipping-label' && value.trackingId
      ? JSON.stringify([value.printExtensionId, value.orderId, value.trackingId]) : null;
    function reserveLabel(status) {
      if (!shipment) return true;
      if (pendingLabels.has(shipment)) {
        status.textContent = 'Printing is already in progress for this shipment. Check the printer queue.';
        return false;
      }
      pendingLabels.add(shipment);
      return true;
    }
    var safe=sanitizeDocument(value.html),nonce=crypto.randomUUID().replace(/-/g,''),overlay=document.createElement('div'),bar=document.createElement('div'),frame=document.createElement('iframe');
    overlay.setAttribute('role','dialog');overlay.setAttribute('aria-label',value.title||'Document preview');overlay.setAttribute('aria-modal','true');
    overlay.style.cssText='position:fixed;inset:16px;z-index:100000;background:white;box-shadow:0 0 0 40px #0008;display:flex;flex-direction:column;padding:16px;gap:12px';
    var title=document.createElement('strong');title.textContent=String(value.title||'Document preview')+' · '+String(value.orderId||'');bar.appendChild(title);
    var print=document.createElement('button');print.textContent='Print';print.style.margin='0 12px';bar.appendChild(print);
    async function checkPrint() {
      if (typeof value.authorizePrint === 'function') await value.authorizePrint();
      if (!overlay.isConnected) throw Error('Preview closed.');
    }
    async function dispatchPrint(savePdf, submit) {
      await checkPrint();
      if (savePdf || !shipment || typeof value.reservePrint !== 'function') return submit();
      var finish = await value.reservePrint();
      var sent = false;
      try {
        // The workspace or print consent may change during the reservation.
        await checkPrint();
        sent = true;
        var result = await submit();
        if (!result || (!result.success && !result.cancelled)) throw Error();
      } catch (error) {
        if (!sent) {
          await finish();
          throw error;
        }
        // An uncertain spooler response must not enable automatic resubmission.
        throw Error('Print outcome unknown. Check the printer queue and contact a manager.');
      }
      await finish();
      return result;
    }
    function browserPrint() {
      if (!shipment || typeof value.reservePrint !== 'function') {
        frame.contentWindow.postMessage({type:'posnic-print-document'},'*');
        return;
      }
      return new Promise(function (resolve, reject) {
        var channel = new MessageChannel();
        var timer = setTimeout(function () {
          channel.port1.close();
          reject(Error('No print response.'));
        }, 120000);
        channel.port1.onmessage = function () {
          clearTimeout(timer);
          channel.port1.close();
          resolve({success:true});
        };
        frame.contentWindow.postMessage({type:'posnic-print-document'},'*',[channel.port2]);
      });
    }
    print.onclick=async function(){
      print.disabled=true;
      try {
        await dispatchPrint(false, browserPrint);
      } catch (error) {
        var message=bar.querySelector('[role="status"]') || document.createElement('span');
        message.setAttribute('role','status');
        message.textContent=error.message;
        bar.appendChild(message);
      } finally {print.disabled=false;}
    };
    // Shipping labels must never inherit the receipt or Windows A4 printer.
    // Keep this device preference on this computer, separate from shop sync.
    var printer=host.electronAPI && host.electronAPI.printer;
    var settings=host.PosnicPro && host.PosnicPro.printSettings;
    var profile=settings && settings.resolveDocument(value);
    if((profile || typeof value.onPrint === 'function') && printer) {
      var feedback=document.createElement('span'), pdf=document.createElement('button'), setup=document.createElement('button');
      feedback.setAttribute('role','status');pdf.textContent='Save PDF';setup.textContent='Print settings';
      setup.onclick=function(){overlay.remove();host.location.hash='/settings/print';};
      async function submit(savePdf){
        if (!savePdf && !reserveLabel(feedback)) return;
        print.disabled=true;pdf.disabled=true;feedback.textContent=savePdf?'Preparing PDF…':'Preparing document…';
        try {
          var result=await dispatchPrint(savePdf, function () {
            return typeof value.onPrint === 'function' ? value.onPrint(savePdf) : settings.printDocument(profile,safe,savePdf);
          });
          if(result && result.cancelled){feedback.textContent='Cancelled. Nothing was submitted.';return;}
          if(!result || !result.success)throw Error(result && result.error || 'Printing did not confirm submission. Check the queue before retrying.');
          feedback.textContent=result.saved?'PDF saved.':'Submitted to the printer. Check the printed output.';
        }catch(error){feedback.textContent=error.message;}finally{if (!savePdf) pendingLabels.delete(shipment);print.disabled=false;pdf.disabled=false;}
      }
      print.onclick=function(){return submit(false);};pdf.onclick=function(){return submit(true);};
      bar.append(pdf,setup,feedback);
    } else if(value.printPurpose==='shipping-label' && printer && typeof printer.print==='function') {
      var controls=document.createElement('div'), devices=document.createElement('select'), paper=document.createElement('select'), status=document.createElement('span');
      devices.setAttribute('aria-label','Shipping label printer');
      paper.setAttribute('aria-label','Shipping label paper size');
      status.setAttribute('role','status');
      controls.style.cssText='display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:8px';
      var sizes={'100x150':[100000,150000],'102x152':[102000,152000],'A5':[148000,210000]};
      [['','Choose label paper size'],['100x150','100 × 150 mm'],['102x152','102 × 152 mm (4 × 6 in)'],['A5','A5 - 148 × 210 mm']].forEach(function(entry){var option=document.createElement('option');option.value=entry[0];option.textContent=entry[1];paper.appendChild(option);});
      var key='posnic.shipping-label-print', saved={};
      try{saved=JSON.parse(host.localStorage.getItem(key)||'{}')||{};}catch(_){}
      var thermal = value.paperSize === 'thermal';
      paper.value=value.paperSize==='A5'?'A5':(thermal && saved.paper==='A5'?'':(sizes[saved.paper]?saved.paper:''));
      var placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Choose shipping label printer';devices.appendChild(placeholder);
      controls.append(devices,paper,status);bar.appendChild(controls);print.disabled=true;
      Promise.resolve().then(function(){return printer.list();}).then(function(list){
        if(!Array.isArray(list))throw Error('Printer list unavailable.');
        list.forEach(function(device){var option=document.createElement('option');option.value=device.name;option.textContent=device.displayName||device.name;devices.appendChild(option);});
        if(list.some(function(device){return device.name===saved.printer;}))devices.value=saved.printer;
        print.disabled=false;
      }).catch(function(){status.textContent='Could not load printers. Close the preview and try again.';});
      print.onclick=async function(){
        var name=devices.value, size=sizes[paper.value];
        if(!name||!size){status.textContent='Choose the label printer and its paper size first.';return;}
        if (!reserveLabel(status)) return;
        print.disabled=true;devices.disabled=true;paper.disabled=true;status.textContent='Sending labels to '+name+'…';
        try{
          var policy="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'";
          var html='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'"></head><body>'+safe+'<style>@page{size:'+size[0]/1000+'mm '+size[1]/1000+'mm;margin:0}html,body{margin:0;padding:0}</style></body></html>';
          var result=await dispatchPrint(false, function () { return printer.print(html,{printerName:name,pageSize:{width:size[0],height:size[1]},fitLabelWidth:true,exactPageSize:true,silent:true,copies:1,landscape:false,printBackground:true}); });
          if(!result||!result.success)throw Error(result&&result.error||'Printer did not confirm submission. Check its queue before retrying.');
          try{host.localStorage.setItem(key,JSON.stringify({printer:name,paper:paper.value}));}catch(_){}
          status.textContent='Labels sent to '+name+'. Check the printed output.';
        }catch(error){status.textContent=error.message||'Labels could not be printed. Check the printer queue before retrying.';}
        finally{pendingLabels.delete(shipment);print.disabled=false;devices.disabled=false;paper.disabled=false;}
      };
    }
    var close=document.createElement('button');close.textContent='Close preview';close.onclick=function(){overlay.remove();};bar.appendChild(close);
    frame.title=value.title||'Document preview';frame.setAttribute('sandbox','allow-scripts allow-modals');frame.setAttribute('referrerpolicy','no-referrer');frame.style.cssText='width:100%;flex:1;border:1px solid #ddd';
    var policy="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-"+nonce+"'; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
    var preview=profile && settings.documentPreview ? settings.documentPreview(profile,safe) : safe;
    frame.srcdoc='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'"></head><body>'+preview+'<script nonce="'+nonce+'">window.addEventListener("message",function(e){if(e.source===parent&&e.data&&e.data.type==="posnic-print-document"){var port=e.ports[0];if(port)window.addEventListener("afterprint",function(){port.postMessage(true);},{once:true});window.print();}});</script></body></html>';
    overlay.appendChild(bar);overlay.appendChild(frame);document.body.appendChild(overlay);close.focus();
    return {opened:true};
  }
  function downloadDocument(value) {
    var types = {xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
    if (!Object.prototype.hasOwnProperty.call(types, value.format) || typeof value.filename !== 'string' || !/^[a-zA-Z0-9_-]{1,100}\.(xlsx|docx)$/.test(value.filename) || !value.filename.endsWith('.' + value.format) || typeof value.base64 !== 'string' || value.base64.length > 4 * 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.base64)) throw Error('Invalid document download.');
    var binary = atob(value.base64), bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    var url = URL.createObjectURL(new Blob([bytes], { type: types[value.format] })), link = document.createElement('a');
    link.href = url; link.download = value.filename; document.body.appendChild(link); link.click(); link.remove();
    setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
    return { downloaded: true };
  }
  // Core printing uses the host preview independently of installed extensions.
  host.PosnicDocumentPreview = { show: showDocument, sanitize: sanitizeDocument };
  host.PosnicExtensionFrame = { mount: mount, sanitizeDocument: sanitizeDocument, showDocument: showDocument, downloadDocument: downloadDocument };
})(window);
