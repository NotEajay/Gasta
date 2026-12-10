const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('../node_modules/typescript');
const {harness,find}=require('./componentHarness.cjs');
const {theme}=require('./currentLowestHarness.cjs');
const root=path.resolve(__dirname,'..');
function load(file,mocks={}){const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:name=>{assert(name in mocks,'Missing '+name);return mocks[name]}});return exports}
const location=load('lib/services/location.ts',{'expo-location':{},'@/constants/regions':{DOE_REGIONS:[],REGION_CENTROIDS:{}}});
const mapping=load('lib/directoryStationMap.ts',{'@/lib/services/location':location});
const format=load('lib/format.ts');
const reportHandoff=load('lib/services/directoryReportSelection.ts');
const origin={latitude:14.6,longitude:121,city:'Manila',regionCode:'NCR'};
const google=(id='google-a',extra={})=>({placeId:id,name:'Shell Main',address:'Manila',latitude:14.61,longitude:121.01,distanceKm:1.5,attributions:[],...extra});
const local=(id='a',extra={})=>({id,name:'Shell Main',address:'Manila',latitude:14.61,longitude:121.01,google_place_id:null,fuel_types:['DIESEL'],...extra});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve}};
const text=n=>Array.isArray(n)?n.map(text).join(''):typeof n==='string'?n:n&&typeof n==='object'?text(n.props?.children):'';
test('Google branches join verified records only through a unique exact Place ID, never similar names',()=>{
 const rows=mapping.buildDirectoryMapStations([google(),google('places/google-b')],[local(),local('b',{google_place_id:'google-b'})],new Set(),origin);
 assert.equal(rows.find(s=>s.placeId==='google-a').directoryStationId,null);
 assert.equal(rows.find(s=>s.placeId==='places/google-b').directoryStationId,'b');
 const ambiguous=mapping.buildDirectoryMapStations([google()],[local('a',{google_place_id:'google-a'}),local('b',{google_place_id:'places/google-a'})],new Set(),origin);
 assert.equal(ambiguous[0].directoryStationId,null);
});
test('unlinked fresh verified locations retain exact record IDs, deduplicate linked branches, and reject distant or invalid points',()=>{
 const stations=[local('linked',{google_place_id:'google-a'}),local('near'),local('far',{latitude:7.1,longitude:125.6}),local('invalid',{latitude:NaN}),local('no-coordinates',{latitude:null}),local('unverified')];
 const rows=mapping.buildDirectoryMapStations([google()],stations,new Set(stations.filter(s=>s.id!=='unverified').map(s=>s.id)),origin);
 assert.equal(rows.length,2);assert.equal(rows.find(s=>s.placeId==='google-a').directoryStationId,'linked');
 assert.equal(rows.find(s=>s.placeId==='directory:near').directoryStationId,'near');
 assert(rows.every(s=>Number.isFinite(s.distanceKm)));
});
test('additional registered points are bounded to the nearest twenty',()=>{
 const stations=Array.from({length:30},(_,i)=>local(String(i),{latitude:14.61+i/1000}));
 const rows=mapping.buildDirectoryMapStations([],stations,new Set(stations.map(s=>s.id)),origin);
 assert.equal(rows.length,20);assert.equal(rows[0].directoryStationId,'0');assert.equal(rows.at(-1).directoryStationId,'19');
});
function screen(options={}){
 const searches=[],routes=[],navigations=[],timers=new Map();let closed=0,listed=0,timerId=0;
 const search=async(...args)=>{searches.push(args);return options.search?options.search(...args):[google(),google('unlinked')];};
 class PlacesError extends Error{}
 const props={slug:'shell',fuelCode:'DIESEL',selectedRegion:options.selectedRegion,preferredCenter:options.preferredCenter,stations:[local('a',{google_place_id:'google-a'}),local('own',{latitude:14.62})],verifiedIds:new Set(['a','own']),
 getPrice:id=>id==='a'||id==='own'?{price:78,source:'Community verified',kind:'verified',verifiedAt:new Date().toISOString()}:{price:70,source:'DOE reference · NCR',kind:'doe'},onClose:()=>closed++,onViewList:()=>listed++};
 const h=harness(path.join(root,'components/prices/DirectoryStationMap.tsx'),{
  '@/constants/regions':{REGION_CENTROIDS:{SOUTH_LUZON:{latitude:13.62,longitude:123.19}}},'@/constants/Theme':theme,'@/lib/format':format,'@/lib/directoryStationMap':mapping,
  'expo-router':{useRouter:()=>({navigate:route=>navigations.push(route),push:route=>navigations.push(route)})},
  '@/lib/services/directoryReportSelection':reportHandoff,
  '@/lib/services/location':{regionFromCoordinates:()=> 'NCR',resolveCurrentPlace:async()=>options.resolveLocation?options.resolveLocation():options.denied?null:origin},
  '@/lib/services/googlePlacesAutocomplete':{PlacesAutocompleteError:PlacesError,isStationBrand:s=>['shell','caltex'].includes(s),searchNearbyFuelStations:search,searchDirectoryFuelStations:search},
  '@/lib/services/routeSelection':{publishRouteSelection:value=>routes.push(value)},
 },'ios',{AbortController,setTimeout:(fn,ms)=>{timers.set(++timerId,{fn,ms});return timerId},clearTimeout:id=>timers.delete(id)});
 const map=()=>find(h.tree,n=>n.props?.onSelect&&n.props?.stations);
 const fire=ms=>{for(const[id,timer]of[...timers])if(timer.ms===ms){timers.delete(id);timer.fn()}};
 return{h,props,searches,routes,navigations,map,async expire(ms){fire(ms);await h.flush();await h.flush()},async settlePan(){fire(800);await h.flush();await h.flush();await h.flush()},get timerCount(){return timers.size},get closed(){return closed},get listed(){return listed},async ready(){await h.flush(props);if(!options.nationwide){find(h.tree,n=>n.props?.accessibilityLabel==='Station map coverage').props.onChange('nearby');await h.flush();}await h.flush()}};
}

test('nearby map renders before a stalled provider finishes and the deadline exposes retry/list',async()=>{
 const waiting=deferred();const s=screen({search:()=>waiting.promise});await s.ready();
 assert(s.map(),'Coordinates should open the map without waiting for Google');
 assert(text(s.h.tree).includes('Searching this area'));
 await s.expire(18000);
 assert(!text(s.h.tree).includes('Searching this area'));
 assert(s.map(),'Keep known local markers available after timeout');
 assert(find(s.h.tree,n=>n.props?.label==='Retry station map'));
 find(s.h.tree,n=>n.props?.label==='View directory list').props.onPress();assert.equal(s.listed,1);
 assert(s.searches.at(-1)[3].aborted);s.h.unmount();assert.equal(s.timerCount,0);
});

test('stalled location cannot trap nationwide browsing or the nearby loading screen',async()=>{
 const location=deferred();const s=screen({nationwide:true,resolveLocation:()=>location.promise});await s.ready();
 await s.expire(6000);assert(s.map(),'Nationwide map/list data stays available without GPS');
 find(s.h.tree,n=>n.props?.accessibilityLabel==='Station map coverage').props.onChange('nearby');await s.h.flush();
 assert(find(s.h.tree,n=>n.props?.label==='View directory list'),'List access must exist while GPS is pending');
 await s.expire(18000);assert(!text(s.h.tree).includes('Finding nearby stations'));
 assert(find(s.h.tree,n=>n.props?.label==='Retry station map'));
 location.resolve(origin);await s.h.flush();assert.equal(s.searches.length,0,'Late GPS must not restart expired search');s.h.unmount();
});

test('timed out paginated search preserves published markers; retry and late responses cannot overwrite each other',async()=>{
 const waiting=deferred();let calls=0;
 const s=screen({nationwide:true,search:async(_b,_lat,_lng,_signal,publish)=>{
  if(calls++===0){publish?.([google('first-page')]);return waiting.promise}return[google('retry-result')];
 }});await s.ready();await s.expire(18000);
 assert(s.map().props.stations.some(p=>p.placeId==='first-page'));
 find(s.h.tree,n=>n.props?.label==='Retry station map').props.onPress();await s.h.flush();await s.h.flush();
 waiting.resolve([google('expired-result')]);await s.h.flush();
 assert(s.map().props.stations.some(p=>p.placeId==='retry-result'));
 assert(!s.map().props.stations.some(p=>p.placeId==='expired-result'));s.h.unmount();
});

test('stalled overview exits loading and retains current markers with regional retry',async()=>{
 const waiting=deferred();let calls=0;
 const s=screen({nationwide:true,search:async()=>calls++===0?[google()]:waiting.promise});await s.ready();
 s.map().props.onViewportChange({latitude:12,longitude:122,zoom:6});await s.settlePan();
 await s.expire(30000);assert(s.map().props.stations.some(p=>p.placeId==='google-a'));
 assert(!text(s.h.tree).includes('Loading stations in other regions'));
 assert(find(s.h.tree,n=>n.props?.label==='Retry other regions'));s.h.unmount();assert.equal(s.timerCount,0);
});
test('map pins use exact verified prices with DOE for unlinked Google branches; selection preserves safe Trip coordinates',async()=>{
 const s=screen();await s.ready();
 const pins=s.map().props.stations;assert.equal(pins.length,3);
 assert.equal(pins.find(p=>p.placeId==='google-a').priceLabel,'₱78.00');assert.equal(pins.find(p=>p.placeId==='directory:own').priceKind,'verified');
 assert.equal(pins.find(p=>p.placeId==='unlinked').priceLabel,'₱70.00');
 s.map().props.onSelect('google-a');await s.h.flush();assert(text(s.h.tree).includes('Community verified'));
 find(s.h.tree,n=>n.props?.accessibilityLabel==='Plan trip to Shell Main').props.onPress();
 assert.equal(s.routes[0].origin.directionsValue,'14.6,121');assert.equal(s.routes[0].destination.directionsValue,'14.61,121.01');
 assert(!JSON.stringify(s.routes).includes('price'));assert.equal(s.closed,1);assert.equal(s.navigations[0],'/(tabs)/trip');s.h.unmount();
});
test('fresh verification changes update pins and selected card without another provider search',async()=>{
 const s=screen();await s.ready();const searchesBefore=s.searches.length;s.map().props.onSelect('google-a');await s.h.flush();
 await s.h.flush({...s.props,getPrice:()=>({price:71,source:'DOE reference · NCR',kind:'doe'}),verifiedIds:new Set()});
 assert.equal(s.map().props.stations.length,2);assert(s.map().props.stations.every(p=>p.priceLabel==='₱71.00'));
 assert(!text(s.h.tree).includes('Community verified'));assert(text(s.h.tree).includes('₱71.00'));assert.equal(s.searches.length,searchesBefore);s.h.unmount();
});
test('denied location preserves list access and never searches or navigates',async()=>{
 const s=screen({denied:true});await s.ready();assert.equal(s.searches.length,0);assert(find(s.h.tree,n=>n.props?.accessibilityRole==='alert'));
 find(s.h.tree,n=>n.props?.label==='View directory list').props.onPress();assert.equal(s.listed,1);assert.equal(s.routes.length,0);s.h.unmount();
});
test('provider failure can retry and unmount aborts the active search',async()=>{
 let count=0;const s=screen({nationwide:true,search:async()=>{if(count++===0)throw Error('private provider detail');return[google()]}});await s.ready();
 assert(!text(s.h.tree).includes('private provider detail'));find(s.h.tree,n=>n.props?.label==='Retry station map').props.onPress();await s.h.flush();await s.h.flush();
 assert(s.map());assert.equal(s.searches.length,2);const signal=s.searches.at(-1)[3];s.h.unmount();assert(signal.aborted);
});
test('late previous-brand searches are discarded and aborted',async()=>{
 const old=deferred();const s=screen({search:slug=>slug==='shell'?old.promise:Promise.resolve([google('caltex',{name:'Caltex'})])});await s.ready();
 await s.h.flush({...s.props,slug:'caltex'});await s.h.flush();old.resolve([google()]);await s.h.flush();
 assert(s.searches[0][3].aborted);assert(s.map().props.stations.some(p=>p.name==='Caltex'));assert(!s.map().props.stations.some(p=>p.placeId==='google-a'));s.h.unmount();
});

test('Nationwide maps all registered coordinates without GPS, distance limits or a twenty-station cap',async()=>{
 const s=screen({nationwide:true,denied:true});await s.ready();assert(s.map().props.nationwide);assert.equal(s.searches.length,0);
 assert.equal(s.map().props.stations.length,2);assert.equal(find(s.h.tree,n=>n.props?.accessibilityRole==='alert'),null);
 const stations=Array.from({length:31},(_,i)=>local(String(i),{latitude:i%2?7.1:16.4,longitude:i%2?125.6:120.6}));
 const rows=mapping.buildDirectoryMapStations([],stations,new Set(),origin,true);assert.equal(rows.length,31);
 assert(rows.some(row=>row.latitude===7.1));assert(rows.some(row=>row.latitude===16.4));s.h.unmount();
});
test('Search this area uses the chosen Philippine map center and keeps nationwide points without GPS',async()=>{
 const s=screen({nationwide:true,denied:true});await s.ready();
 s.map().props.onSearchArea({latitude:7.1,longitude:125.6});await s.h.flush();await s.h.flush();
 assert.equal(s.searches.length,1);assert.equal(s.searches[0][1],7.1);assert.equal(s.searches[0][2],125.6);
 assert(s.map().props.focusArea);assert(s.map().props.stations.some(p=>p.placeId==='directory:own'));s.h.unmount();
});
test('GPS denial while planning leaves Nationwide browsing available and never uses the map center as Trip origin',async()=>{
 const s=screen({nationwide:true,denied:true});await s.ready();s.map().props.onSelect('directory:a');await s.h.flush();
 find(s.h.tree,n=>n.props?.accessibilityLabel==='Plan trip to Shell Main').props.onPress();await s.h.flush();
 assert.equal(s.routes.length,0);assert(s.map());assert(text(s.h.tree).includes('Allow location access to plan a trip'));s.h.unmount();
});

test('nationwide browsing starts in the granted user area without requesting GPS permission',async()=>{
 const s=screen({nationwide:true});await s.ready();
 assert.equal(s.map().props.origin.latitude,origin.latitude);assert.equal(s.map().props.origin.longitude,origin.longitude);
 assert.equal(s.map().props.focusArea,true);assert.equal(s.map().props.nationwide,true);
 s.h.unmount();
});

test('without GPS the map starts in the selected area and keeps nationwide exploration available',async()=>{
 const s=screen({nationwide:true,denied:true,selectedRegion:'SOUTH_LUZON',preferredCenter:{latitude:13.63,longitude:123.2}});await s.ready();
 assert.equal(s.map().props.origin.latitude,13.63);assert.equal(s.map().props.origin.longitude,123.2);
 assert.equal(s.map().props.focusArea,true);assert.equal(s.map().props.nationwide,true);
 assert.equal(s.searches.length,1);s.h.unmount();
});

test('opening a local directory fetches Google markers automatically even when no directory records have coordinates',async()=>{
 const s=screen({nationwide:true});s.props.stations=[local('no-coordinates',{latitude:null,longitude:null})];
 await s.ready();
 assert.equal(s.searches.length,1);
 assert.equal(s.searches[0][1],origin.latitude);assert.equal(s.searches[0][2],origin.longitude);
 assert(s.map().props.stations.some(p=>p.placeId==='google-a'));
 assert(s.map().props.stations.every(p=>p.placeId!=='directory:no-coordinates'));
 s.h.unmount();
});

test('directory Report price uses the exact stored station ID and selected fuel without planning a trip',async()=>{
 const s=screen();await s.ready();s.map().props.onSelect('google-a');await s.h.flush();
 find(s.h.tree,n=>n.props?.accessibilityLabel==='Report price at Shell Main').props.onPress();
 const route=s.navigations[0];assert.equal(route.pathname,'/(tabs)/prices/report');
 assert.equal(route.params.station_id,'a');assert.equal(route.params.fuel_type,'DIESEL');
 assert.equal(route.params.region,'NCR');assert.equal(route.params.map_selection,undefined);
 assert.equal(s.closed,1);assert.equal(s.routes.length,0);s.h.unmount();
});
test('unlinked Google report hands off the exact branch and coordinates in memory without a database write',async()=>{
 const s=screen();await s.ready();s.map().props.onSelect('unlinked');await s.h.flush();
 find(s.h.tree,n=>n.props?.accessibilityLabel==='Report price at Shell Main').props.onPress();
 const route=s.navigations[0];assert.equal(route.params.station_id,undefined);assert(route.params.map_selection);
 const branch=reportHandoff.readDirectoryReport(route.params.map_selection);
 assert.equal(branch.placeId,'unlinked');assert.equal(branch.latitude,14.61);assert.equal(branch.longitude,121.01);
 assert.equal(branch.address,'Manila');assert.equal(branch.companySlug,'shell');
 assert.equal(reportHandoff.readDirectoryReport('forged-token'),null);
 assert.equal(s.routes.length,0);s.h.unmount();
});

test('panning discovers new areas, retains prior Google stations, and avoids re-fetching visited areas',async()=>{
 const s=screen({nationwide:true,search:async(_brand,lat)=>[google(lat<10?'davao':'manila',{latitude:lat})]});await s.ready();
 assert.equal(s.searches.length,1);
 s.map().props.onViewportChange({latitude:7.1,longitude:125.6,zoom:12});await s.settlePan();
 assert.equal(s.searches.length,2);assert(s.map().props.stations.some(p=>p.placeId==='manila'));assert(s.map().props.stations.some(p=>p.placeId==='davao'));
 s.map().props.onViewportChange({latitude:origin.latitude,longitude:origin.longitude,zoom:12});await s.settlePan();assert.equal(s.searches.length,2);
 s.h.unmount();
});
test('a failed new area keeps earlier discovered markers and exposes retry',async()=>{
 const s=screen({nationwide:true,search:async(_brand,lat)=>{if(lat<10)throw Error('provider failed');return[google()]}});await s.ready();
 s.map().props.onViewportChange({latitude:7.1,longitude:125.6,zoom:12});await s.settlePan();
 assert(s.map().props.stations.some(p=>p.placeId==='google-a'));
 assert(find(s.h.tree,n=>n.props?.label==='Retry station map'));s.h.unmount();
});

test('zooming out discovers regional clusters once and still allows detailed searches in overview areas',async()=>{
 const s=screen({nationwide:true,search:async(_brand,latitude,longitude)=>[google(`area-${latitude}-${longitude}`,{latitude,longitude})]});await s.ready();
 s.map().props.onViewportChange({latitude:12,longitude:122,zoom:6});await s.settlePan();
 assert.equal(s.searches.length,1+mapping.DIRECTORY_OVERVIEW_AREAS.length);
 for(const area of mapping.DIRECTORY_OVERVIEW_AREAS) assert(s.map().props.stations.some(p=>p.placeId===`area-${area.latitude}-${area.longitude}`));
 assert(s.map().props.stations.some(p=>p.placeId===`area-${origin.latitude}-${origin.longitude}`));
 const count=s.searches.length;
 s.map().props.onViewportChange({latitude:12,longitude:122,zoom:7});await s.settlePan();assert.equal(s.searches.length,count);
 const area=mapping.DIRECTORY_OVERVIEW_AREAS[0];
 s.map().props.onViewportChange({...area,zoom:12});await s.settlePan();assert.equal(s.searches.length,count+1);
 s.h.unmount();
});
test('overview failures retain markers and retry only unsuccessful regions',async()=>{
 let failing=true;
 const failed=mapping.DIRECTORY_OVERVIEW_AREAS[0];
 const s=screen({nationwide:true,search:async(_brand,latitude,longitude)=>{
  if(failing&&latitude===failed.latitude)throw Error('provider failed');
  return[google(`area-${latitude}-${longitude}`,{latitude,longitude})];
 }});await s.ready();
 s.map().props.onViewportChange({latitude:12,longitude:122,zoom:6});await s.settlePan();
 assert(s.map().props.stations.some(p=>p.placeId===`area-${origin.latitude}-${origin.longitude}`));
 const retry=find(s.h.tree,n=>n.props?.label==='Retry other regions');assert(retry);
 const count=s.searches.length;failing=false;retry.props.onPress();await s.h.flush();await s.h.flush();
 assert.equal(s.searches.length,count+1);assert(s.map().props.stations.some(p=>p.placeId===`area-${failed.latitude}-${failed.longitude}`));s.h.unmount();
});

test('selected station actions work while later provider pages are still loading; popup is centered',async()=>{
 const waiting=deferred();const s=screen({nationwide:true,search:async(_brand,_lat,_lng,_signal,publish)=>{publish?.([google()]);return waiting.promise}});
 await s.ready();s.map().props.onSelect('google-a');await s.h.flush();
 const popup=find(s.h.tree,n=>n.props?.testID==='directory-map-selected-station');assert(popup);assert.equal(popup.props.accessibilityViewIsModal,true);assert.equal(popup.props.style.justifyContent,'center');
 find(s.h.tree,n=>n.props?.accessibilityLabel==='Report price at Shell Main').props.onPress();assert.equal(s.navigations.length,1);
 waiting.resolve([google()]);s.h.unmount();
});
test('shared reporting map selects exact branch without a trip action or premature navigation',async()=>{
 const chosen=[],navigation=[];const s=screen({nationwide:true});s.props.onPickStation=station=>chosen.push(station);s.props.onNavigate=action=>navigation.push(action);
 await s.ready();s.map().props.onSelect('google-a');await s.h.flush();
 assert.equal(find(s.h.tree,n=>n.props?.accessibilityLabel==='Plan trip to Shell Main'),null);
 find(s.h.tree,n=>n.props?.accessibilityLabel==='Report price at Shell Main').props.onPress();assert.equal(chosen[0].directoryStationId,'a');assert.equal(s.navigations.length,0);s.h.unmount();
});
test('directory navigation can be deferred until its parent native modal dismisses',async()=>{
 const pending=[];const s=screen();s.props.onNavigate=action=>pending.push(action);await s.ready();s.map().props.onSelect('google-a');await s.h.flush();
 find(s.h.tree,n=>n.props?.accessibilityLabel==='Report price at Shell Main').props.onPress();assert.equal(s.navigations.length,0);assert.equal(pending.length,1);pending[0]();assert.equal(s.navigations.length,1);s.h.unmount();
});
