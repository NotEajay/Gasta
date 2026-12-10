const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const ts=require('../node_modules/typescript');
const {harness,find}=require('./componentHarness.cjs');
const {theme}=require('./currentLowestHarness.cjs');
const root=path.resolve(__dirname,'..');
const code=file=>ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const documentModule={};vm.runInNewContext(code('components/maps/stationMapDocument.ts'),{exports:documentModule});
const station={placeId:'places/caltex',name:'Caltex Naga',address:'Naga City',latitude:13.63,longitude:123.19,distanceKm:1,attributions:[]};
const origin={latitude:13.62,longitude:123.18};
const config={origin,stations:[station],apiKey:'public-display-key',mapId:'DEMO_MAP_ID',channel:'test-channel'};
test('map bridge accepts only current-map messages and known station IDs',()=>{
 const read=documentModule.readStationMapMessage,ids=new Set([station.placeId]);
 assert.equal(read('not JSON','test-channel',ids),null);
 assert.equal(read({type:'select',channel:'old-map',placeId:station.placeId},'test-channel',ids),null);
 assert.equal(read({type:'select',channel:'test-channel',placeId:'unknown'},'test-channel',ids),null);
 assert.equal(read({type:'select',channel:'test-channel',placeId:station.placeId},'test-channel',ids).placeId,station.placeId);
 assert.equal(read(JSON.stringify({type:'ready',channel:'test-channel'}),'test-channel',ids).type,'ready');
});
test('HTML safely encodes station names and does not turn provider labels into scripts',()=>{
 const html=documentModule.createStationMapHtml({...config,stations:[{...station,name:'</script><script>alert(1)</script>\u2028'}]});
 assert(!html.includes('</script><script>alert(1)'));
 assert(html.includes('\\u003c/script\\u003e'));
 assert(html.includes("' station-icon'"));assert(!html.includes('innerHTML'));
});
function runtime(input=config){
 const sent=[],created=[],markers=[],timers=[],maps=[];
 function element(tag){const listeners={};const classes=new Set();const e={tag,listeners,classList:{add:n=>classes.add(n),remove:n=>classes.delete(n)},setAttribute(){},addEventListener:(n,f)=>listeners[n]=f};created.push(e);return e;}
 class Bounds{extend(){}}
 class Map{constructor(el,options){this.options=options;this.controls={TOP_LEFT:[]};this.listeners={};this.zoom=14;maps.push(this)}fitBounds(bounds){this.bounds=bounds;this.zoom=6}getZoom(){return this.zoom}setZoom(n){this.zoom=n}panTo(){}addListener(name,fn){const previous=this.listeners[name];this.listeners[name]=()=>{previous?.();fn()}}getProjection(){return {fromLatLngToPoint:p=>({x:p.lng*10,y:p.lat*10})}}getBounds(){return {contains:p=>!this.onlyNorth || p.lat>14}}getCenter(){return{lat:()=>7.1,lng:()=>125.6}}}
 class Marker{constructor(options){this.options=options;this.map=options.map;this.listeners={};markers.push(this)}addListener(name,fn){this.listeners[name]=fn}}
 const google={maps:{importLibrary:async name=>name==='maps'?{Map}:{AdvancedMarkerElement:Marker},LatLngBounds:Bounds,LatLng:class{constructor(p){Object.assign(this,p)}},event:{addListenerOnce(){}},ControlPosition:{TOP_LEFT:'TOP_LEFT'}}};
 const listeners={};const window={addEventListener:(name,fn)=>listeners[name]=fn,ReactNativeWebView:{postMessage:raw=>sent.push(JSON.parse(raw))}};
 const document={addEventListener(){},createElement:element,getElementById:()=>({}),head:{appendChild:el=>created.push(el)}};
 const context={window,document,google,setTimeout:fn=>{timers.push(fn);return 1},clearTimeout(){}};
 const html=documentModule.createStationMapHtml(input);vm.runInNewContext(html.match(/<script>([\s\S]*)<\/script>/)[1],context);
 return {sent,created,markers,timers,window,maps,update(value){listeners.message({data:value})}};
}
test('Google map draws origin and station pins; selecting a pin sends only its ID',async()=>{
 const s=runtime();await s.window.initStationMap();
 assert.equal(s.markers.length,2);assert.equal(s.markers[1].options.title,'Caltex Naga');
 assert(s.sent.some(message=>message.type==='ready'));s.markers[1].options.content.listeners.click();
 assert.equal(s.sent.at(-1).type,'select');assert.equal(s.sent.at(-1).placeId,station.placeId);assert(!JSON.stringify(s.sent).includes('public-display-key'));
 const script=s.created.find(e=>e.tag==='script');assert(script.src.startsWith('https://maps.googleapis.com/maps/api/js?'));assert(script.src.includes('libraries=marker'));
});
test('SDK load, authentication and timeout failures send a friendly error state',()=>{
 for(const fail of [s=>s.window.gm_authFailure(),s=>s.created.find(e=>e.tag==='script').onerror(),s=>s.timers[0]()]){const s=runtime();fail(s);assert.equal(s.sent.at(-1).type,'error')}
});
test('price pins keep source text safe and put verified station prices above DOE references',async()=>{
 const input={...config,stations:[{...station,priceLabel:'₱78.00',priceSource:'Community verified </script>',priceKind:'verified'}]};
 const html=documentModule.createStationMapHtml(input);assert(!html.includes('Community verified </script>'));
 const s=runtime(input);await s.window.initStationMap();
 assert.equal(s.markers[1].options.content.textContent,'₱78.00');assert.equal(s.markers[1].options.zIndex,1000);
 s.markers[1].options.content.listeners.click();assert.equal(s.sent.at(-1).placeId,station.placeId);
});
test('Nationwide fits the Philippines without a fake user pin and searches only after zooming in',async()=>{
 const s=runtime({...config,nationwide:true});await s.window.initStationMap();
 assert.equal(s.markers.length,1);assert.equal(s.maps[0].bounds.south,4.5);
 const search=s.created.find(e=>e.textContent==='Zoom in to search');assert(search.disabled);
 search.listeners.click();assert(!s.sent.some(m=>m.type==='search-area'));
 s.maps[0].setZoom(12);s.maps[0].listeners.idle();assert.equal(search.textContent,'Search this area');
 search.listeners.click();assert.equal(s.sent.at(-1).type,'search-area');assert.equal(s.sent.at(-1).latitude,7.1);assert.equal(s.sent.at(-1).longitude,125.6);
});
test('area-search bridge rejects forged, stale and non-Philippine coordinates',()=>{
 const read=documentModule.readStationMapMessage;
 for(const bad of [{latitude:NaN,longitude:125},{latitude:90,longitude:121},{latitude:14,longitude:0},{latitude:'14',longitude:121},{latitude:14,longitude:121,channel:'old'}])assert.equal(read({type:'search-area',channel:'test-channel',...bad},'test-channel',new Set()),null);
 assert.equal(read({type:'search-area',channel:'test-channel',latitude:7.1,longitude:125.6},'test-channel',new Set()).latitude,7.1);
});
test('map controller ignores stale document messages after a retry',async()=>{
 const selected=[];const h=harness(path.join(root,'components/maps/GoogleStationMap.tsx'),{'@/constants/Theme':theme,'./stationMapDocument':documentModule},'web',{process:{env:{EXPO_PUBLIC_GOOGLE_MAPS_API_KEY:'public'}}});
 await h.flush({origin,stations:[station],onSelect:id=>selected.push(id)});
 const surface=()=>find(h.tree,n=>n.props?.html&&n.props?.onMessage);
 const initial=surface().props;const channel=JSON.parse(initial.html.match(/var config=(.*);/)[1]).channel;
 initial.onMessage({type:'select',channel,placeId:station.placeId});assert.equal(selected.length,1);
 initial.onMessage({type:'error',channel});await h.flush();find(h.tree,n=>n.props?.accessibilityLabel==='Retry Google Maps').props.onPress();await h.flush();
 surface().props.onMessage({type:'select',channel,placeId:station.placeId});assert.equal(selected.length,1);h.unmount();
});
test('native WebView passes bridge messages and blocks unrelated top-level navigation',async()=>{
 const messages=[],links=[];const h=harness(path.join(root,'components/maps/StationMapSurface.native.tsx'),{'react-native-webview':{WebView:'WebView'},'react-native':{Linking:{openURL:async url=>links.push(url)}}},'ios',{process:{env:{EXPO_PUBLIC_SITE_URL:'https://app.example'}},URL});
 await h.flush({html:'<html></html>',onMessage:v=>messages.push(v),onError(){}});
 assert.equal(h.tree.props.source.baseUrl,'https://app.example/');
 h.tree.props.onMessage({nativeEvent:{data:'selected'}});assert.equal(messages[0],'selected');
 assert.equal(h.tree.props.onShouldStartLoadWithRequest({url:'about:blank'}),true);
 assert.equal(h.tree.props.onShouldStartLoadWithRequest({url:'https://unrelated.example/'}),false);
 assert.equal(h.tree.props.onShouldStartLoadWithRequest({url:'https://www.google.com/maps'}),false);assert.equal(links.length,1);h.unmount();
});

test('unchanged polling results keep the current map document and its viewport',async()=>{
 const h=harness(path.join(root,'components/maps/GoogleStationMap.tsx'),{'@/constants/Theme':theme,'./stationMapDocument':documentModule},'web',{process:{env:{EXPO_PUBLIC_GOOGLE_MAPS_API_KEY:'public'}}});
 const props={origin,stations:[station],nationwide:true,onSelect(){}};await h.flush(props);
 const html=find(h.tree,n=>n.props?.html).props.html;
 await h.flush({...props,origin:{...origin},stations:[{...station}]});assert.equal(find(h.tree,n=>n.props?.html).props.html,html);
 await h.flush({...props,stations:[{...station,priceLabel:'₱80.00'}]});assert.equal(find(h.tree,n=>n.props?.html).props.html,html);
 assert(JSON.parse(find(h.tree,n=>n.props?.update).props.update).stations[0].priceLabel==='₱80.00');h.unmount();
});

test('dense map groups nearby stations while retaining every ID as zoom separates them',async()=>{
 const stations=Array.from({length:200},(_,i)=>({...station,placeId:'place-'+i,latitude:13.6+i*.0003,longitude:123.19,priceLabel:'—',priceKind:'unavailable'}));
 const s=runtime({...config,nationwide:true,stations});await s.window.initStationMap();
 const visible=()=>s.markers.filter(marker=>marker.map===s.maps[0]);
 assert(visible().length<20,'A country view should show counts rather than hundreds of badges');
 assert(s.markers.length<20,'Offscreen and clustered individual stations must not allocate hundreds of native map markers');
 assert(visible().some(marker=>marker.options.content.className.includes('cluster')));
 const cluster=visible().find(marker=>marker.options.content.className.includes('cluster'));
 cluster.options.content.listeners.click();assert(s.maps[0].bounds.south<=13.6);assert(s.maps[0].bounds.north>=13.6);
 s.maps[0].zoom=16;s.maps[0].listeners.idle();
 assert.equal(visible().length,200,'Zooming in must reveal stations rather than dropping them');
 assert(visible().every(marker=>marker.options.content.className.includes('station-icon')));
 assert(visible().every(marker=>marker.options.content.textContent.includes('⛽')));
 s.maps[0].onlyNorth=true;s.maps[0].listeners.idle();assert.equal(visible().length,0,'Offscreen stations should not be drawn');
});
test('nearby viewport loads at local zoom and viewport messages preserve user pan on refreshed prices',async()=>{
 const s=runtime({...config,nationwide:true,focusArea:true});await s.window.initStationMap();assert.equal(s.maps[0].zoom,12);
 const h=harness(path.join(root,'components/maps/GoogleStationMap.tsx'),{'@/constants/Theme':theme,'./stationMapDocument':documentModule},'web',{process:{env:{EXPO_PUBLIC_GOOGLE_MAPS_API_KEY:'public'}}});
 const props={origin,stations:[station],nationwide:true,focusArea:true,onSelect(){}};await h.flush(props);
 let surface=find(h.tree,n=>n.props?.html&&n.props?.onMessage).props;
 const channel=JSON.parse(surface.html.match(/var config=(.*);/)[1]).channel;
 surface.onMessage({type:'viewport',channel,latitude:14.6,longitude:121,zoom:15});
 await h.flush({...props,stations:[{...station,priceLabel:'₱70.00'}]});
 assert.equal(find(h.tree,n=>n.props?.html).props.html,surface.html);
 surface.onMessage({type:'error',channel});await h.flush();find(h.tree,n=>n.props?.accessibilityLabel==='Retry Google Maps').props.onPress();await h.flush();
 const payload=JSON.parse(find(h.tree,n=>n.props?.html).props.html.match(/var config=(.*);/)[1]);
 assert.equal(payload.initialView.latitude,14.6);assert.equal(payload.initialView.zoom,15);
 h.unmount();
});


test('WebView marker grouping works when the native engine returns bytecode from function.toString',async()=>{
 const nativeModule={};
 // Hermes may return a bytecode body rather than JavaScript source. Emulate that
 // on native functions before producing the HTML, then execute in a fresh WebView context.
 vm.runInNewContext("Function.prototype.toString=function(){return 'function () { [bytecode] }'};\n"+code('components/maps/stationMapDocument.ts'),{exports:nativeModule});
 const input={...config,nationwide:true,focusArea:true,stations:[station,{...station,placeId:'other',latitude:13.63001}]};
 const html=nativeModule.createStationMapHtml(input);
 assert(!html.includes('[bytecode]'));
 const sent=[],created=[],active=[];
 const element=()=>({classList:{add(){},remove(){}},setAttribute(){},addEventListener(){}});
 class Map{constructor(){this.controls={TOP_LEFT:[]}}getZoom(){return 12}setZoom(){}panTo(){}getCenter(){return{lat:()=>13.62,lng:()=>123.18}}getProjection(){return{fromLatLngToPoint:p=>({x:p.lng,y:p.lat})}}getBounds(){return{contains:()=>true}}addListener(){}}
 class Marker{constructor(options){active.push(options)}addListener(){}}
 const window={addEventListener(){},ReactNativeWebView:{postMessage:v=>sent.push(JSON.parse(v))}};
 const document={addEventListener(){},createElement:()=>{const e=element();created.push(e);return e},getElementById:element,head:{appendChild(){}}};
 const google={maps:{importLibrary:async n=>n==='maps'?{Map}:{AdvancedMarkerElement:Marker},LatLngBounds:class{extend(){}},LatLng:class{constructor(p){Object.assign(this,p)}},ControlPosition:{TOP_LEFT:'TOP_LEFT'}}};
 vm.runInNewContext(html.match(/<script>([\s\S]*)<\/script>/)[1],{window,document,google,setTimeout(){},clearTimeout(){}});
 await window.initStationMap();
 assert(sent.some(m=>m.type==='ready'));assert(!sent.some(m=>m.type==='error'));
 assert(active.some(m=>m.content.className.includes('cluster')&&m.content.textContent==='2'));
});

test('discovery and price updates use the same document, channel, and camera for a moving search center', async()=>{
 const selected=[];const h=harness(path.join(root,'components/maps/GoogleStationMap.tsx'),{'@/constants/Theme':theme,'./stationMapDocument':documentModule},'web',{process:{env:{EXPO_PUBLIC_GOOGLE_MAPS_API_KEY:'public'}}});
 const props={origin,stations:[station],nationwide:true,focusArea:true,onSelect:id=>selected.push(id)};await h.flush(props);
 const first=find(h.tree,n=>n.props?.html).props;
 const channel=JSON.parse(first.html.match(/var config=(.*);/)[1]).channel;
 const added={...station,placeId:'new-area',latitude:7.1,longitude:125.6};
 await h.flush({...props,origin:{latitude:7.1,longitude:125.6},stations:[station,added]});
 const current=find(h.tree,n=>n.props?.html).props;
 assert.equal(current.html,first.html);assert.equal(JSON.parse(current.update).channel,channel);
 current.onMessage({type:'select',channel,placeId:added.placeId});assert.equal(selected[0],added.placeId);
 await h.flush({...props,stations:[station]});find(h.tree,n=>n.props?.html).props.onMessage({type:'select',channel,placeId:added.placeId});assert.equal(selected.length,1);h.unmount();
});
test('live prices update existing markers without resetting zoom or rebuilding stable clusters',async()=>{
 const s=runtime({...config,nationwide:true,focusArea:true});await s.window.initStationMap();
 s.maps[0].zoom=16;const count=s.markers.length,marker=s.markers[0];
 s.update(documentModule.createStationMapUpdate({...config,nationwide:true,stations:[{...station,priceLabel:'₱88',priceKind:'verified'}]}));
 assert.equal(s.maps.length,1);assert.equal(s.maps[0].zoom,16);assert.equal(s.markers.length,count);assert.equal(s.markers[0],marker);
 assert.equal(marker.options.content.textContent,'₱88');s.maps[0].listeners.idle();assert.equal(s.markers.length,count);
 const dense=runtime({...config,nationwide:true,stations:[station,{...station,placeId:'adjacent',latitude:13.630001}]});await dense.window.initStationMap();
 const total=dense.markers.length;dense.maps[0].listeners.idle();dense.maps[0].listeners.idle();assert.equal(dense.markers.length,total);
});
test('data arriving mid-zoom waits for idle and keeps the user zoom level',async()=>{
 const s=runtime({...config,nationwide:true,focusArea:true});await s.window.initStationMap();
 s.maps[0].listeners.zoom_changed();s.maps[0].zoom=15;
 const count=s.markers.length;
 const added={...station,placeId:'new',latitude:14.6};
 s.update(documentModule.createStationMapUpdate({...config,nationwide:true,stations:[station,added]}));
 assert.equal(s.markers.length,count);s.maps[0].listeners.idle();
 assert.equal(s.maps.length,1);assert.equal(s.maps[0].zoom,15);assert(s.markers.some(marker=>marker.options.title===added.name&&marker.options.position.lat===added.latitude));
});
test('update bridge rejects stale channels and malformed coordinates, and queues data before SDK readiness',async()=>{
 const s=runtime({...config,nationwide:true});
 const added={...station,placeId:'queued',latitude:14.6};
 s.update(documentModule.createStationMapUpdate({...config,nationwide:true,stations:[station,added]}));await s.window.initStationMap();
 assert(s.markers.some(marker=>marker.options.position.lat===14.6));
 const count=s.markers.length;
 for(const bad of [{...config,channel:'stale',stations:[{...station,placeId:'bad'}]},{...config,stations:[{...station,placeId:'bad',latitude:NaN}]}])s.update(documentModule.createStationMapUpdate(bad));
 assert.equal(s.markers.length,count);
});
test('native live updates reuse WebView source and resend the newest payload after document readiness',async()=>{
 const h=harness(path.join(root,'components/maps/StationMapSurface.native.tsx'),{'react-native-webview':{WebView:'WebView'},'react-native':{Linking:{openURL:async()=>{}}}},'ios',{process:{env:{}},URL});
 await h.flush({html:'<html></html>',update:'one',onMessage(){},onError(){}});
 const source=h.tree.props.source,scripts=[];h.tree.props.ref.current={injectJavaScript:script=>scripts.push(script)};
 await h.flush({html:'<html></html>',update:'two',onMessage(){},onError(){}});
 assert.equal(h.tree.props.source,source);assert(scripts.at(-1).includes('two'));
 h.tree.props.onLoadEnd();h.tree.props.onMessage({nativeEvent:{data:JSON.stringify({type:'ready'})}});
 assert(scripts.at(-1).includes('two'));h.unmount();
});

test('country-view commands move the existing map once while ordinary updates preserve the camera', async () => {
 const s = runtime({ ...config, nationwide: true, focusArea: true }); await s.window.initStationMap();
 const command = { key: 1, latitude: 12.5, longitude: 122, zoom: 6 };
 s.update(documentModule.createStationMapUpdate({ ...config, nationwide: true, viewRequest: command }));
 assert.equal(s.maps.length, 1); assert.equal(s.maps[0].zoom, 6);
 s.maps[0].zoom = 15;
 s.update(documentModule.createStationMapUpdate({ ...config, nationwide: true, viewRequest: command }));
 assert.equal(s.maps[0].zoom, 15, 'A price/discovery update must not repeat the camera command');
});
