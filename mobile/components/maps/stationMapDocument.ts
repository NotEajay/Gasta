import type { NearbyFuelStation } from '@/lib/services/googlePlacesAutocomplete';

export interface PricedMapStation extends NearbyFuelStation {
  priceLabel?: string;
  priceSource?: string;
  priceKind?: 'verified' | 'doe' | 'unavailable';
}

export interface StationMapProps {
  origin: { latitude: number; longitude: number };
  stations: PricedMapStation[];
  onSelect: (placeId: string) => void;
  nationwide?: boolean;
  focusArea?: boolean;
  initialView?: { latitude: number; longitude: number; zoom: number };
  viewRequest?: { key: number; latitude: number; longitude: number; zoom: number };
  onSearchArea?: (center: { latitude: number; longitude: number }) => void;
  onViewportChange?: (view: { latitude: number; longitude: number; zoom: number }) => void;
  onClearSelection?: () => void;
}
export interface StationMapSurfaceProps {
  html: string;
  update?: string;
  onMessage: (value: unknown) => void;
  onError: () => void;
}

type MapMessage = { type: 'ready' | 'error' | 'clear-selection' } | { type: 'select'; placeId: string }
  | { type: 'search-area'; latitude: number; longitude: number }
  | { type: 'viewport'; latitude: number; longitude: number; zoom: number };

export function readStationMapMessage(raw: unknown, channel: string, ids: Set<string>): MapMessage | null {
  let message: unknown = raw;
  if (typeof raw === 'string') {
    try { message = JSON.parse(raw); } catch { return null; }
  }
  if (!message || typeof message !== 'object') return null;
  const value = message as Record<string, unknown>;
  if (value.channel !== channel) return null;
  if (value.type === 'ready' || value.type === 'error' || value.type === 'clear-selection') return { type: value.type };
  if (value.type === 'viewport' && typeof value.latitude === 'number' && typeof value.longitude === 'number' &&
    Number.isFinite(value.latitude) && Number.isFinite(value.longitude) && Math.abs(value.latitude) <= 90 && Math.abs(value.longitude) <= 180 &&
    typeof value.zoom === 'number' && Number.isFinite(value.zoom) && value.zoom >= 0 && value.zoom <= 24) {
    return { type: 'viewport', latitude: value.latitude, longitude: value.longitude, zoom: value.zoom };
  }
  if (value.type === 'search-area' && typeof value.latitude === 'number' && typeof value.longitude === 'number' &&
    Number.isFinite(value.latitude) && Number.isFinite(value.longitude) && value.latitude >= 4 && value.latitude <= 22.5 && value.longitude >= 116 && value.longitude <= 127) {
    return { type: 'search-area', latitude: value.latitude, longitude: value.longitude };
  }
  return value.type === 'select' && typeof value.placeId === 'string' && ids.has(value.placeId)
    ? { type: 'select', placeId: value.placeId } : null;
}

/** Serialize only map data; provider text never becomes executable markup. */
function mapData(config: { origin: StationMapProps['origin']; stations: PricedMapStation[]; channel: string; nationwide?: boolean; focusArea?: boolean; viewRequest?: StationMapProps['viewRequest'] }) {
  return { ...config, stations: config.stations.map(({ placeId, name, latitude, longitude, priceLabel, priceSource, priceKind }) => ({ placeId, name, latitude, longitude, priceLabel, priceSource, priceKind })) };
}
function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
export function createStationMapUpdate(config: Parameters<typeof mapData>[0]): string {
  return safeJson({ ...mapData(config), type: 'update-stations' });
}

/** The document has one lifetime; prices and discovered stations use the bridge. */
export function createStationMapHtml(config: Omit<StationMapProps, 'onSelect' | 'onSearchArea'> & { apiKey: string; mapId: string; channel: string }): string {
  const data = safeJson(mapData(config));
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1"><meta name="referrer" content="strict-origin-when-cross-origin"><title>Nearby station map</title>
<style>html,body,#map{height:100%;width:100%;padding:0;margin:0;background:#EDF1F4;font-family:Arial,sans-serif}.station-pin{width:40px;height:40px;border-radius:50%;background:#3E5FB5;color:#fff;border:3px solid #fff;box-shadow:0 2px 6px #192d4255;font-size:14px;font-weight:700;cursor:pointer}.station-pin.price-pin{width:auto;min-width:52px;height:32px;padding:0 8px;border-radius:11px;font-size:12px;border-width:2px;white-space:nowrap;box-shadow:0 1px 3px #192d4233}.station-pin.cluster{width:38px;height:38px;border-radius:50%;background:#192D42;border:2px solid #fff;font-size:12px}.station-pin.station-icon{width:32px;height:32px;border:2px solid #fff;padding:0;min-width:0;border-radius:11px;font-size:18px;line-height:26px}.station-pin.station-icon[data-label="true"]:after{content:attr(data-name);position:absolute;top:33px;left:50%;transform:translateX(-50%);max-width:116px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:#fff;color:#192D42;padding:3px 6px;border-radius:5px;font:600 11px Arial;box-shadow:0 1px 3px #192d4222}.station-pin{position:relative;touch-action:manipulation}.station-pin:focus-visible{outline:3px solid #DCE9B5;outline-offset:2px}.station-pin.verified{background:#1F6B67}.station-pin.selected{background:#DCE9B5;color:#192D42;border-color:#192D42}.you{width:16px;height:16px;border:3px solid #fff;border-radius:50%;background:#2563EB;box-shadow:0 0 0 4px #2563eb33}.recenter{background:#fff;border:1px solid #D5DDEB;color:#192D42;border-radius:10px;min-height:40px;padding:0 12px;margin:10px;font:600 12px Arial;cursor:pointer}</style></head><body><div id="map" role="region" aria-label="Google Maps nearby fuel stations"></div><script>
(function(){
  var config=${data};
  var applyUpdate=null,pendingUpdate=null;
  function receiveUpdate(event){
    if(event.source&&event.source!==window.parent&&event.source!==window)return;
    var value=event.data;
    if(typeof value==='string'){try{value=JSON.parse(value);}catch(error){return;}}
    if(!value||value.type!=='update-stations'||value.channel!==config.channel||!Array.isArray(value.stations))return;
    if(!value.origin||!Number.isFinite(value.origin.latitude)||!Number.isFinite(value.origin.longitude))return;
    if(!value.stations.every(function(station){return typeof station.placeId==='string'&&Number.isFinite(station.latitude)&&Math.abs(station.latitude)<=90&&Number.isFinite(station.longitude)&&Math.abs(station.longitude)<=180;}))return;
    pendingUpdate=value;if(applyUpdate)applyUpdate(value);
  }
  window.addEventListener('message',receiveUpdate);
  document.addEventListener('message',receiveUpdate);
  // Keep WebView code as literal source: Hermes function.toString() can return
  // bytecode placeholders which are not executable in the WebView's engine.
  function groupPins(points,width,height){
    var groups=[],buckets=Object.create(null);
    for(var i=0;i<points.length;i++){
      var point=points[i],group=null,best=Infinity,cx=Math.floor(point.x/width),cy=Math.floor(point.y/height);
      // Only neighboring buckets can overlap this marker. Retain first-match
      // order so selected/verified pins keep their priority at bucket edges.
      for(var dx=-1;dx<=1;dx++)for(var dy=-1;dy<=1;dy++){
        var candidates=buckets[(cx+dx)+':'+(cy+dy)]||[];
        for(var j=0;j<candidates.length;j++){
          var index=candidates[j],candidate=groups[index];
          if(index<best&&Math.abs(candidate.x-point.x)<width&&Math.abs(candidate.y-point.y)<height){group=candidate;best=index;}
        }
      }
      if(group)group.indices.push(point.index);
      else{var key=cx+':'+cy;if(!buckets[key])buckets[key]=[];buckets[key].push(groups.length);groups.push({indices:[point.index],x:point.x,y:point.y});}
    }
    return groups;
  }
  function send(type,id,center,zoom){var message={type:type,channel:config.channel};if(id)message.placeId=id;if(center){message.latitude=center.lat();message.longitude=center.lng();if(type==='viewport')message.zoom=zoom;}
    if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify(message));
    else window.parent.postMessage(message,'*');
  }
  var timeout=setTimeout(function(){send('error');},15000);
  window.gm_authFailure=function(){clearTimeout(timeout);send('error');};
  window.initStationMap=async function(){try{
    var maps=await google.maps.importLibrary('maps');
    var markers=await google.maps.importLibrary('marker');
    var origin={lat:config.origin.latitude,lng:config.origin.longitude};
    var map=new maps.Map(document.getElementById('map'),{center:origin,zoom:14,mapId:config.mapId,disableDefaultUI:true,zoomControl:true,clickableIcons:false,gestureHandling:'greedy'});
    var user=document.createElement('div');user.className='you';user.setAttribute('aria-label','Your location');
    var userMarker=null;if(!config.nationwide)userMarker=new markers.AdvancedMarkerElement({map:map,position:origin,title:'Your location',content:user});
    var bounds=new google.maps.LatLngBounds();bounds.extend(origin);
    var pins=[],pinEntries=Object.create(null),clusterEntries=Object.create(null),selectedId=null,moving=false,dirty=false,lastViewRequest=null;
    map.addListener('dragstart',function(){moving=true;selectedId=null;pins.forEach(function(item){if(item.pin)item.pin.classList.remove('selected');});send('clear-selection');});
    map.addListener('zoom_changed',function(){moving=true;});
    function paintPin(item){
      var station=item.station,zoom=map.getZoom();
      var hasPrice=station.priceLabel&&station.priceKind!=='unavailable'&&station.priceLabel!=='—';
      var wide=zoom>=10;
      var className='station-pin'+(!wide&&!hasPrice?' cluster':hasPrice?' price-pin'+(station.priceKind==='verified'?' verified':''):' station-icon')+(station.placeId===selectedId?' selected':'');
      item.pin.className=className;
      item.pin.textContent=hasPrice?station.priceLabel:!wide?'1':'⛽\uFE0E';
      item.pin.setAttribute('data-label',String(!hasPrice&&zoom>=14));
      item.pin.setAttribute('data-name',station.name);
      item.pin.setAttribute('aria-label','Select '+station.name+(hasPrice?', '+station.priceLabel+', '+station.priceSource:''));
      item.marker.title=station.name;
    }
    function ensureMarker(item){
      if(!item.marker){
        var pin=document.createElement('button');pin.type='button';
        item.pin=pin;
        item.marker=new markers.AdvancedMarkerElement({map:null,position:{lat:item.station.latitude,lng:item.station.longitude},title:item.station.name,content:pin,zIndex:item.station.priceKind==='verified'?1000:undefined});
        // One DOM listener: a second AdvancedMarker listener can fire the same
        // press twice and skip zoom levels on Android WebView.
        pin.addEventListener('click',item.select);
      }
      paintPin(item);
    }
    function updateStations(){
      var nextEntries=Object.create(null),nextPins=[];
      config.stations.forEach(function(station,index){
        var item=pinEntries[station.placeId];
        if(!item){
          item={pin:null,marker:null,station:station};
          (function(entry){entry.select=function(event){
            if(event&&event.stopPropagation)event.stopPropagation();
            selectedId=entry.station.placeId;ensureMarker(entry);
            pins.forEach(function(p){if(p.pin)p.pin.classList.remove('selected');});
            entry.pin.classList.add('selected');
            map.panTo({lat:entry.station.latitude,lng:entry.station.longitude});
            send('select',entry.station.placeId);
          };})(item);
        }
        var old=item.station;item.station=station;
        if(item.marker){
          if(old.latitude!==station.latitude||old.longitude!==station.longitude)item.marker.position={lat:station.latitude,lng:station.longitude};
          item.marker.zIndex=station.priceKind==='verified'?1000:undefined;
          paintPin(item);
        }
        nextEntries[station.placeId]=item;nextPins.push(item);
      });
      Object.keys(pinEntries).forEach(function(id){if(!nextEntries[id]&&pinEntries[id].marker)pinEntries[id].marker.map=null;});
      pinEntries=nextEntries;pins=nextPins;
      if(selectedId&&!pinEntries[selectedId]){selectedId=null;send('clear-selection');}
      dirty=false;
    }
    function layoutPins(){
      var zoom=map.getZoom(),projection=map.getProjection&&map.getProjection(),viewport=map.getBounds&&map.getBounds();
      if(!projection)return;
      var scale=Math.pow(2,zoom),points=[],visible=Object.create(null),nextClusters=Object.create(null);
      pins.forEach(function(item,index){
        var position={lat:item.station.latitude,lng:item.station.longitude};
        if(viewport&&!viewport.contains(position))return;
        var pixel=projection.fromLatLngToPoint(new google.maps.LatLng(position));
        points.push({index:index,x:pixel.x*scale,y:pixel.y*scale});
      });
      points.sort(function(a,b){return Number(pins[b.index].station.placeId===selectedId)-Number(pins[a.index].station.placeId===selectedId)||Number(pins[b.index].station.priceKind==='verified')-Number(pins[a.index].station.priceKind==='verified');});
      groupPins(points,82,48).forEach(function(group){
        var first=pins[group.indices[0]];
        if(group.indices.length===1){ensureMarker(first);visible[first.station.placeId]=true;return;}
        var key=JSON.stringify(group.indices.map(function(index){return pins[index].station.placeId;}).sort());
        var entry=clusterEntries[key];
        if(!entry){
          var pin=document.createElement('button');pin.type='button';
          var marker=new markers.AdvancedMarkerElement({map:map,position:{lat:first.station.latitude,lng:first.station.longitude},content:pin,zIndex:2000});
          entry={pin:pin,marker:marker,indices:group.indices};
          (function(cluster){function expand(event){if(event&&event.stopPropagation)event.stopPropagation();var currentZoom=map.getZoom();var anchor=pins[cluster.indices[0]];
            if(currentZoom>=20){var current=cluster.indices.findIndex(function(index){return pins[index].station.placeId===selectedId;});pins[cluster.indices[(current+1)%cluster.indices.length]].select();return;}
            var south=90,north=-90,west=180,east=-180;
            cluster.indices.forEach(function(index){var station=pins[index].station;south=Math.min(south,station.latitude);north=Math.max(north,station.latitude);west=Math.min(west,station.longitude);east=Math.max(east,station.longitude);});
            if(north-south<0.00002&&east-west<0.00002){map.panTo({lat:anchor.station.latitude,lng:anchor.station.longitude});map.setZoom(Math.min(20,currentZoom+1));}
            else{map.fitBounds({south:south,north:north,west:west,east:east},56);google.maps.event.addListenerOnce(map,'idle',function(){if(map.getZoom()>20)map.setZoom(20);});}}
            cluster.pin.addEventListener('click',expand);
          })(entry);
        }
        entry.indices=group.indices;
        var className='station-pin cluster'+(first.station.placeId===selectedId?' selected':'');
        if(entry.pin.className!==className)entry.pin.className=className;
        var label=String(group.indices.length);if(entry.pin.textContent!==label)entry.pin.textContent=label;
        entry.pin.setAttribute('aria-label',(zoom>=20?'Browse ':'Zoom in to ')+group.indices.length+' stations');
        var position={lat:first.station.latitude,lng:first.station.longitude};
        if(!entry.position||entry.position.lat!==position.lat||entry.position.lng!==position.lng)entry.marker.position=position;
        entry.position=position;nextClusters[key]=entry;
      });
      pins.forEach(function(item){if(!item.marker)return;var target=visible[item.station.placeId]?map:null;if(item.marker.map!==target)item.marker.map=target;});
      Object.keys(clusterEntries).forEach(function(key){if(!nextClusters[key])clusterEntries[key].marker.map=null;});
      clusterEntries=nextClusters;
    }
    updateStations();config.stations.forEach(function(station){bounds.extend({lat:station.latitude,lng:station.longitude});});
    function showCountry(){map.fitBounds({south:4.5,north:21.5,west:116.5,east:127},24);}
    if(config.initialView){map.panTo({lat:config.initialView.latitude,lng:config.initialView.longitude});map.setZoom(config.initialView.zoom);}
    else if(config.nationwide){if(config.focusArea){map.panTo(origin);map.setZoom(12);}else showCountry();}
    else if(config.stations.length){map.fitBounds(bounds,48);google.maps.event.addListenerOnce(map,'idle',function(){if(map.getZoom()>16)map.setZoom(16);});}
    function refreshPins(){try{if(dirty)updateStations();layoutPins();}catch(error){send('error');}}
    function settled(){moving=false;refreshPins();send('viewport',null,map.getCenter(),map.getZoom());}
    refreshPins();map.addListener('idle',settled);map.addListener('projection_changed',function(){if(!moving)refreshPins();});
    applyUpdate=function(value){config.origin=value.origin;config.stations=value.stations;config.focusArea=value.focusArea;dirty=true;
      if(value.viewRequest&&value.viewRequest.key!==lastViewRequest){lastViewRequest=value.viewRequest.key;map.panTo({lat:value.viewRequest.latitude,lng:value.viewRequest.longitude});map.setZoom(value.viewRequest.zoom);}
      if(!config.nationwide){userMarker.position={lat:config.origin.latitude,lng:config.origin.longitude};}
      recenter.textContent=config.nationwide?(config.focusArea?'Starting area':'Philippines'):'My location';
      if(!moving)refreshPins();
    };
    var recenter=document.createElement('button');recenter.type='button';recenter.className='recenter';recenter.textContent=config.nationwide?(config.focusArea?'Starting area':'Philippines'):'My location';recenter.addEventListener('click',function(){if(config.nationwide&&!config.focusArea)showCountry();else{map.panTo({lat:config.origin.latitude,lng:config.origin.longitude});map.setZoom(config.focusArea?12:14);}});map.controls[google.maps.ControlPosition.TOP_LEFT].push(recenter);
    if(config.nationwide){
      var search=document.createElement('button');search.type='button';search.className='recenter';
      function searchLabel(){search.disabled=map.getZoom()<10;search.textContent=search.disabled?'Zoom in to search':'Search this area';}
      searchLabel();map.addListener('idle',searchLabel);
      search.addEventListener('click',function(){if(map.getZoom()>=10)send('search-area',null,map.getCenter());});
      map.controls[google.maps.ControlPosition.TOP_LEFT].push(search);
    }
    if(pendingUpdate)applyUpdate(pendingUpdate);
    clearTimeout(timeout);send('ready');
  }catch(error){clearTimeout(timeout);send('error');}};
  var script=document.createElement('script');script.async=true;script.src='https://maps.googleapis.com/maps/api/js?key='+encodeURIComponent(config.apiKey)+'&v=weekly&loading=async&libraries=marker&callback=initStationMap';script.onerror=function(){clearTimeout(timeout);send('error');};document.head.appendChild(script);
})();
</script></body></html>`;
}
