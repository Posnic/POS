'use strict';
const query=new URLSearchParams(location.search);
const state=query.get('state'),code=query.get('code');
history.replaceState(null,'',location.pathname);
if(/^[a-zA-Z0-9_-]{43}$/.test(state||'')){
    const channel=new BroadcastChannel('assist-provider-'+state);
    channel.postMessage({state,code});
    channel.close();
    window.close();
}
