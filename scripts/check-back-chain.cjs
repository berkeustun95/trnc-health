// Android back chain (App.js) — 87 cases in all (the OK line prints the live total): 45 (+2 for Yeme-İçme) from the "back keeps your place" slices
// (2026-09-27), +1 on 2026-10-01 for an event opened from the redesign Home banner, +2 on 2026-10-02 for the check-in feed, +1 on 2026-10-07 for its add-place form. +1 on 2026-10-09 for Oteller as its own screen. +2 on 2026-10-10 for Duyurular (detail, then module). +1 on 2026-10-13 for Ehliyet (closes the module). +1 on 2026-10-18 for an Eatery partner opened from the Explore map pin. +2 on 2026-10-20 for the Eatery basket page (rides eateryPartnerBackRef). +3 on 2026-10-21 for the Eatery "Ne yesem?" quiz page (rides eateryListBackRef). +2 for Sepetim opened from the quiz results bar. +2 on 2026-11-23 for the Döveç projects overlay over Konaklama (layer step, list closes the overlay). +2 on 2026-10-28 for a North Houses apartment over Konaklama (Günlük Kiralık). +4 on 2026-11-07 for Araçlar (list, car, dealer over car, car over dealer). +1 on 2026-11-14 for Home's Tüm hizmetler layer (consumed by homeBackRef) and +6 for the HomeScreen backRef body itself (run against its own state: search, Tüm hizmetler, directory, gate directory, nothing open). +4 on 2026-11-14 for Onboarding v2 (Start exits, Start exits even with stale module state behind it, Auth returns to Start, Screen 2 exits without deciding; the proxy's session is overridden with sessionRef in the case state). +2 on 2026-11-14 pinning that the force-update block wins over the Onboarding v2 roots (duty list from a push, with and without a session). +1 on 2026-11-15 for the Onboarding v2 second notification offer (a sheet over Home: back declines it and closes nothing beneath). +5 on 2026-12-18 for the Events organiser add form (above Events, Etkinliklerim and the hub). +6 on 2026-12-30 for the weekly draw screen. Extracts the handler body registered through addBackListener and runs it
// against a Proxy scope, asserting which close each state reaches. The same body is what
// the iOS edge swipe dispatches, so this covers both platforms' back.
//   npm run backchain:check            (reads App.js)
//   node scripts/check-back-chain.cjs <file>
const fs=require('fs'); const path=require('path')
const file=process.argv[2] || path.join(__dirname,'..','App.js')
const src=fs.readFileSync(file,'utf8')
// The anchor must be found, or the brace scan below would parse an arbitrary block and
// report on it — a test that runs green on the wrong code.
const ANCHOR="const sub = addBackListener(() => {"
const start=src.indexOf(ANCHOR)
if(start===-1){ console.error(`back chain: anchor not found in ${file}: ${ANCHOR}`); process.exit(1) }
let i=start+ANCHOR.length-1, d=0, j=i
for(;j<src.length;j++){ if(src[j]==='{')d++; else if(src[j]==='}'){d--; if(!d)break} }
const body=src.slice(i+1,j)
// Positive control: the slice is the chain — first line the force tier, last the root exit.
if(!body.includes("updateTier === 'force'") || !/return false\s*$/.test(body)){
  console.error('back chain: extracted body is not the back chain\n'+body.slice(0,200)); process.exit(1)
}
const fn=new Function('ctx',`with(ctx){ ${body} }`)
function run(state, home=null, prof=null, refs={}){
  const calls=[]
  const ctx=new Proxy({}, {has:()=>true, get:(_,k)=>{
    if(k===Symbol.unscopables) return undefined
    if(k in state) return state[k]
    if(k in refs) return {current: refs[k]}
    if(k==='homeBackRef') return {current: home}
    if(k==='profileGuardRef') return {current: prof}
    if(k==='oliCloseRef') return {current: ()=>calls.push('oliClose')}
    if(k==='sessionRef') return {current: {user:{id:'u'}}}
    if(typeof k==='string' && (/^(set|close|petsSubBack)/.test(k))) return (...a)=>calls.push(k+'('+a.map(x=>JSON.stringify(x)).join(',')+')')
    if(k==='closePetHotel') return ()=>calls.push('closePetHotel')
    if(k==='console') return {log:()=>{}}   // the chain logs a [push-route] breadcrumb before closeDutyList
    if(typeof k==='string' && k.endsWith('Ref')) return {current:null}
    return undefined }})
  const r=fn(ctx); return {r, calls:calls.join(' ')}
}
// carsStack is App state initialised to [] (an array is always there; the chain reads its length).
const base={updateTier:null, activeTab:'home', showWelcome:false, carsStack:[]}
const cases4=[
 ['Place open, check-in page up -> closes check-in only', {...base, showExplore:true, selectedExplorePlace:{id:1}}, {placeBackRef:()=>true}, r=>r.calls===''],
 ['Place open -> closes place, NOT the module', {...base, showExplore:true, selectedExplorePlace:{id:1}}, {placeBackRef:()=>false, exploreBackRef:()=>{throw new Error('module asked')}}, r=>r.calls==='setSelectedExplorePlace(null)'],
 ['Explore layer (saved/submit/group) -> module step, no close', {...base, showExplore:true}, {exploreBackRef:()=>true}, r=>r.calls===''],
 ['Explore top level -> closes module', {...base, showExplore:true}, {exploreBackRef:()=>false}, r=>r.calls==='setShowExplore(false)'],
 ['Check-in feed (Keşfet) -> closes the feed', {...base, activeTab:'map', showCheckinFeed:true}, {}, r=>r.calls==='setShowCheckinFeed(false)'],
 ['Check-in feed + add-place form -> closes the form, NOT the feed', {...base, activeTab:'map', showCheckinFeed:true}, {checkinFeedBackRef:()=>true}, r=>r.r===true && r.calls===''],
 ['Check-in feed + place open -> closes the place, NOT the feed', {...base, activeTab:'map', showCheckinFeed:true, selectedExplorePlace:{id:1}}, {placeBackRef:()=>false}, r=>r.calls==='setSelectedExplorePlace(null)'],
 ['Renovation layer (partner/category) -> module step, no close', {...base, showHomeServices:true}, {homeServicesBackRef:()=>true}, r=>r.calls===''],
 ['Renovation top -> closes module', {...base, showHomeServices:true}, {homeServicesBackRef:()=>false}, r=>r.calls==='setShowHomeServices(false)'],
 ['Student Hub layer (conv/profile/uni) -> hub step, no close', {...base, showStudentHub:true}, {studentHubBackRef:()=>true}, r=>r.calls===''],
 ['Student Hub top -> closes hub', {...base, showStudentHub:true}, {studentHubBackRef:()=>false}, r=>r.calls==='setShowStudentHub(false)'],
 ['eSIM over hub -> closes eSIM, not hub', {...base, showStudentHub:true, showEsim:true}, {studentHubBackRef:()=>{throw new Error('hub asked')}}, r=>r.calls.startsWith('setShowEsim(false)')],
 ['SCROLL SPOT Renovation category -> landing (module step, not close)', {...base, showHomeServices:true}, {homeServicesBackRef:()=>true}, r=>r.calls===''],
 ['SCROLL SPOT Explore Submit/Saved/MySubs -> back into Explore', {...base, showExplore:true}, {exploreBackRef:()=>true}, r=>r.calls===''],
 ['SCROLL SPOT Explore check-in -> back to the place', {...base, showExplore:true, selectedExplorePlace:{id:1}}, {placeBackRef:()=>true}, r=>r.calls===''],
 ['SCROLL SPOT Pets vet directory -> back to Owning (origin)', {...base, showPets:true, petsSubScreen:'vetdirectory'}, {}, r=>r.calls==='petsSubBack()'],
 ['SCROLL SPOT Pets hotel -> back to origin page', {...base, showPets:true, petsSubScreen:'pethotel'}, {}, r=>r.calls==='closePetHotel()'],
 ['SCROLL SPOT Hub <- Welcome Guide (guide closes, hub stays)', {...base, showStudentHub:true, showNewcomerEssentials:true}, {studentHubBackRef:()=>{throw new Error('hub asked')}}, r=>r.calls==='setShowNewcomerEssentials(false)'],
 ['S8 Guide card open -> closes card, not guide', {...base, showNewcomerEssentials:true}, {guideBackRef:()=>true}, r=>r.calls===''],
 ['S8 Rates over guide -> closes rates, guide stays', {...base, showNewcomerEssentials:true, showExchangeRates:true}, {guideBackRef:()=>{throw new Error('guide asked')}}, r=>r.calls==='setShowExchangeRates(false)'],
 ['Hotels (Home tile) -> closes hotels', {...base, showHotels:true}, {}, r=>r.r===true && r.calls==='setShowHotels(false) setHotelsQuery("")'],
 ['Günlük Kiralık apartment open over Konaklama -> closes the apartment only, NOT the module', {...base, showAccommodation:true, openedRental:{slug:'yasemin-2plus1'}}, {}, r=>r.r===true && r.calls==='setOpenedRental(null)'],
 ['Döveç projects overlay over Konaklama, a layer open (project / form / thank-you) -> steps back inside it, nothing closes', {...base, showAccommodation:true, openedDovec:true}, {dovecBackRef:()=>true}, r=>r.r===true && r.calls===''],
 ['Döveç projects overlay at its list -> closes the overlay only, NOT the module', {...base, showAccommodation:true, openedDovec:true}, {dovecBackRef:()=>false}, r=>r.r===true && r.calls==='setOpenedDovec(false)'],
 ['Admin Döveç preview, a layer open -> steps back inside it, preview stays', {...base, adminPreview:'dovec'}, {dovecBackRef:()=>true}, r=>r.r===true && r.calls===''],
 ['Admin Döveç preview at its list -> closes the preview', {...base, adminPreview:'dovec'}, {dovecBackRef:()=>false}, r=>r.r===true && r.calls==='setAdminPreview(null)'],
 ['Konaklama, no overlay open -> closes the module (the apartment overlay is not left holding back)', {...base, showAccommodation:true, openedRental:null}, {}, r=>r.r===true && r.calls==='setShowAccommodation(false)'],
 ['S10 Duty over notifications -> closes duty, notifs stay', {...base, showNotifs:true, showDutyList:true}, {}, r=>r.calls==='closeDutyList()'],
 ['S10 Facility reviews -> closes reviews, not profile', {...base, selectedFacility:{id:1}}, {facilityBackRef:()=>true}, r=>r.calls===''],
 ['S10 Facility over Garages -> closes facility, garages stay', {...base, showGarages:true, selectedFacility:{id:1}}, {facilityBackRef:()=>false, garagesBackRef:()=>{throw new Error('garages asked')}}, r=>r.calls==='setSelectedFacility(null)'],
 ['S10 Towing over Garages -> closes towing, garages stay', {...base, showGarages:true, showTowing:true}, {garagesBackRef:()=>{throw new Error('garages asked')}}, r=>r.calls==='setShowTowing(false)'],
 ['S10 Garages Compare -> module step', {...base, showGarages:true}, {garagesBackRef:()=>true}, r=>r.calls===''],
 ['S10 Jobs detail/category -> module step', {...base, showJobPostings:true}, {jobsBackRef:()=>true}, r=>r.calls===''],
 ['S10 Jobs top -> closes', {...base, showJobPostings:true}, {jobsBackRef:()=>false}, r=>r.calls==='setShowJobPostings(false)'],
 ['S10 Transport layer -> module step', {...base, showTransport:true}, {transportBackRef:()=>true}, r=>r.calls===''],
 ['Duyurular detail open -> closes the detail, NOT the module', {...base, showDuyurular:true}, {duyurularBackRef:()=>true}, r=>r.r===true && r.calls===''],
 ['Duyurular list -> closes the module', {...base, showDuyurular:true}, {duyurularBackRef:()=>false}, r=>r.calls==='setShowDuyurular(false)'],
 ['Eatery partner page -> closes the partner, NOT the list', {...base, showEatery:true, eateryPartner:{id:1}}, {}, r=>r.r===true && r.calls==='setEateryPartner(null)'],
 ['Eatery partner opened from the map pin -> leaves the module AND the partner (one press, back on the map)', {...base, showEatery:true, eateryPartner:{id:1}, eateryFromMap:true}, {}, r=>r.r===true && r.calls==='setShowEatery(false) setEateryPartner(null)'],
 ['Eatery dish photo viewer open -> closes the viewer only, NOT the partner', {...base, showEatery:true, eateryPartner:{id:1}}, {eateryPartnerBackRef:()=>true}, r=>r.r===true && r.calls===''],
 ['Eatery dish photo viewer open over a map-opened partner -> viewer only, module stays', {...base, showEatery:true, eateryPartner:{id:1}, eateryFromMap:true}, {eateryPartnerBackRef:()=>true}, r=>r.r===true && r.calls===''],
 ['Eatery basket page (Sepetim) open -> closes the page only (it rides eateryPartnerBackRef like the photo viewer), NOT the partner', {...base, showEatery:true, eateryPartner:{id:1}}, {eateryPartnerBackRef:()=>true}, r=>r.r===true && r.calls===''],
 ['Eatery basket page open over a map-opened partner -> page only, module and partner stay', {...base, showEatery:true, eateryPartner:{id:1}, eateryFromMap:true}, {eateryPartnerBackRef:()=>true}, r=>r.r===true && r.calls===''],
 ['Eatery quiz page (Ne yesem?) open over the list -> steps/closes the quiz only, module stays', {...base, showEatery:true}, {eateryListBackRef:()=>true}, r=>r.r===true && r.calls===''],
 ['Eatery quiz closed (handler declines) -> back closes the module', {...base, showEatery:true}, {eateryListBackRef:()=>false}, r=>r.r===true && r.calls==='setShowEatery(false)'],
 ['Eatery Sepetim opened from the quiz bar -> Back closes the basket page only (partner menu stays)', {...base, showEatery:true, eateryPartner:{id:1}}, {eateryPartnerBackRef:()=>true}, r=>r.r===true && r.calls===''],
 ['Eatery Sepetim closed again (partner handler declines) over a quiz-opened partner -> closes the partner, back on the quiz results', {...base, showEatery:true, eateryPartner:{id:1}}, {eateryPartnerBackRef:()=>false}, r=>r.r===true && r.calls==='setEateryPartner(null)'],
 ['Eatery partner-scoped quiz open over the partner page -> steps/closes the quiz only (rides eateryPartnerBackRef), NOT the partner', {...base, showEatery:true, eateryPartner:{id:1}}, {eateryPartnerBackRef:()=>true}, r=>r.r===true && r.calls===''],
 ['Eatery partner-scoped quiz closed (handler declines) -> back closes the partner as before', {...base, showEatery:true, eateryPartner:{id:1}}, {eateryPartnerBackRef:()=>false}, r=>r.r===true && r.calls==='setEateryPartner(null)'],
 ['Eatery partner opened from a quiz result -> closes the partner first, the quiz handler is not asked', {...base, showEatery:true, eateryPartner:{id:1}}, {eateryListBackRef:()=>{throw new Error("quiz asked")}}, r=>r.r===true && r.calls==='setEateryPartner(null)'],
 ['Eatery list -> closes the module', {...base, showEatery:true}, {}, r=>r.r===true && r.calls==='setShowEatery(false)'],
 ['Ehliyet -> closes the module', {...base, showEhliyet:true}, {}, r=>r.calls==='setShowEhliyet(false)'],
 // Araçlar: carsStack holds the layers over the list (constants/cars.js pushCarsLayer; scripts/test-cars-ui.mjs
 // proves which layer closeCarsLayer leaves on top). Every layer pops one step, never the module.
 ['Araçlar list -> closes the module', {...base, showCars:true, carsStack:[]}, {}, r=>r.r===true && r.calls==='setShowCars(false)'],
 ['Araçlar car detail over the list -> closes the detail only, list stays', {...base, showCars:true, carsStack:[{kind:'car',car:{id:'a'}}]}, {}, r=>r.r===true && r.calls==='closeCarsLayer()'],
 ['Araçlar dealer page over a car -> back to the car, NOT the list', {...base, showCars:true, carsStack:[{kind:'car',car:{id:'a'}},{kind:'dealer',dealer:{id:'d'}}]}, {}, r=>r.r===true && r.calls==='closeCarsLayer()'],
 ['Araçlar car opened from the dealer page -> back to the dealer, NOT the module', {...base, showCars:true, carsStack:[{kind:'car',car:{id:'a'}},{kind:'dealer',dealer:{id:'d'}},{kind:'car',car:{id:'b'}}]}, {}, r=>r.r===true && r.calls==='closeCarsLayer()'],
 ['S10 Insurance layer -> module step', {...base, showInsurance:true}, {insuranceBackRef:()=>true}, r=>r.calls===''],
 ['S10 Grooming onboarding -> module step', {...base, showGrooming:true}, {groomingBackRef:()=>true}, r=>r.calls===''],
 ['S10 Towing detail over Garages -> closes detail only', {...base, showGarages:true, showTowing:true}, {towingBackRef:()=>true, garagesBackRef:()=>{throw new Error('garages asked')}}, r=>r.calls===''],
 ['S10 Towing detail standalone -> closes detail only', {...base, showTowing:true}, {towingBackRef:()=>true}, r=>r.calls===''],
 ['Beaches layer -> module step', {...base, showExploreBeach:true}, {exploreBackRef:()=>true}, r=>r.calls===''],
 // Onboarding v2. No session: only Start or Auth renders, so nothing behind them may consume back.
 ['Start (no session) -> exits the app, as Welcome did', {...base, sessionRef:{current:null}, showWelcome:true}, {homeBackRef:()=>{throw new Error('home asked')}}, r=>r.r===false && r.calls===''],
 ['Start with stale module state from the signed-out session -> still exits, closes nothing unseen', {...base, sessionRef:{current:null}, showWelcome:true, showEvents:true, activeTab:'profile'}, {}, r=>r.r===false && r.calls===''],
 ['Auth (no session) -> back to Start', {...base, sessionRef:{current:null}, showWelcome:false}, {}, r=>r.r===true && r.calls==='setShowWelcome(true)'],
 ['Screen 2 (duty offer) -> exits without deciding (pending survives; no tab or module close)', {...base, onbStepRef:{current:'duty'}, activeTab:'profile', showEvents:true}, {}, r=>r.r===false && r.calls===''],
 ['Second notification offer over Home (+ Notifications beneath) -> declines the sheet only, nothing beneath closes', {...base, dutyReoffer:'later', showNotifs:true, oliSheetOpen:true}, {homeBackRef:()=>{throw new Error('home asked')}}, r=>r.r===true && r.calls==='closeDutyReoffer()'],
 // Force tier above the Onboarding v2 roots: the duty list (the escape screen) closes back to the modal, never an exit.
 ['Force tier + duty list -> closeDutyList, no exit (even with Screen 2 pending)', {...base, updateTier:'force', showDutyList:true, onbStepRef:{current:'duty'}}, {}, r=>r.r===true && r.calls==='closeDutyList()'],
 ['Force tier + no session + duty list -> closeDutyList, not Start, no exit', {...base, updateTier:'force', showDutyList:true, sessionRef:{current:null}, showWelcome:false}, {}, r=>r.r===true && r.calls==='closeDutyList()'],
 // Etkinliklerim (Profil row, EVENTS_ORGANISER): its sheets are Modals that close themselves on back, so the chain only ever sees the screen.
 ['Etkinliklerim open over Profile -> closes the screen, stays on the Profile tab', {...base, activeTab:'profile', showMyEvents:true}, {}, r=>r.r===true && r.calls==='setShowMyEvents(false)'],
 ['Etkinliklerim open, Profile guard would have fired -> the screen wins', {...base, activeTab:'profile', showMyEvents:true}, {}, r=>r.r===true && !r.calls.includes('setActiveTab')],
 // İşletmem hub and İşletmeni bağla (EVENTS_ORGANISER): each closes to the Profile tab; the Keşfet place page the hub can open sits above the hub.
 ['İşletmem hub open over Profile -> closes the hub, stays on the Profile tab', {...base, activeTab:'profile', orgHub:{place_id:'p'}}, {}, r=>r.r===true && r.calls==='setOrgHub(null)'],
 ['İşletmeni bağla open over Profile -> closes the screen, stays on the Profile tab', {...base, activeTab:'profile', orgLink:{code:''}}, {}, r=>r.r===true && r.calls==='setOrgLink(null)'],
 ['İşletmem hub + Keşfet place page over it -> closes the place page, NOT the hub', {...base, activeTab:'profile', orgHub:{place_id:'p'}, selectedExplorePlace:{id:1}}, {placeBackRef:()=>false}, r=>r.r===true && r.calls==='setSelectedExplorePlace(null)'],
 ['İşletmem hub, Profile guard would have fired -> the hub wins', {...base, activeTab:'profile', orgHub:{place_id:'p'}}, {}, r=>r.r===true && !r.calls.includes('setActiveTab')], // The add form (events organiser slice 2): above the Events tab, Etkinliklerim and the hub. It is asked first (an open sheet closes inside it), then it closes alone.
 ['Add form with a sheet open -> the form closes the sheet itself, nothing else closes', {...base, eventForm:{draft:null,ownerPlace:null}, showMyEvents:true}, {eventFormBackRef:()=>true, }, r=>r.r===true && r.calls===''],
 ['Add form over Etkinliklerim -> closes the form, NOT the list', {...base, activeTab:'profile', eventForm:{draft:null,ownerPlace:null}, showMyEvents:true}, {eventFormBackRef:()=>false}, r=>r.r===true && r.calls==='setEventForm(null)'],
 ['Add form over the Events tab -> closes the form, NOT the Events screen', {...base, eventForm:{draft:null,ownerPlace:null}, showEvents:true}, {eventFormBackRef:()=>false}, r=>r.r===true && r.calls==='setEventForm(null)'],
 ['Add form over an İşletmem hub -> closes the form, NOT the hub', {...base, activeTab:'profile', eventForm:{draft:null,ownerPlace:{place_id:'p'}}, orgHub:{place_id:'p'}}, {eventFormBackRef:()=>false}, r=>r.r===true && r.calls==='setEventForm(null)'],
 ['Add form, Profile guard would have fired -> the form wins', {...base, activeTab:'profile', eventForm:{draft:null,ownerPlace:null}}, {eventFormBackRef:()=>false}, r=>r.r===true && !r.calls.includes('setActiveTab')],
 ['Weekly draw, an inner view (rules) -> the screen steps back itself, stays open', {...base, activeTab:'map', CHECKIN_DRAW:true, showDraw:{view:'rules'}}, {drawBackRef:()=>true}, r=>r.r===true && r.calls===''],
 ['Weekly draw at its main view -> closes the screen', {...base, activeTab:'map', CHECKIN_DRAW:true, showDraw:{view:'main'}}, {drawBackRef:()=>false}, r=>r.r===true && r.calls==='setShowDraw(null)'],
 ['Weekly draw + its privacy page -> closes the page only', {...base, CHECKIN_DRAW:true, showDraw:{view:'rules'}, showLegal:true}, {drawBackRef:()=>{throw new Error('draw asked')}}, r=>r.r===true && r.calls==='setShowLegal(false)'],
 ['Notifications over the weekly draw -> closes notifications first', {...base, CHECKIN_DRAW:true, showDraw:{view:'main'}, showNotifs:true}, {drawBackRef:()=>{throw new Error('draw asked')}}, r=>r.calls==='closeNotifs()'],
 ['Weekly draw over Events and Explore -> closes the draw only', {...base, CHECKIN_DRAW:true, showDraw:{view:'main'}, showEvents:true, showExplore:true}, {exploreBackRef:()=>{throw new Error('module asked')}}, r=>r.calls==='setShowDraw(null)'],
 ['Weekly draw switched off -> a left-over state holds nothing', {...base, CHECKIN_DRAW:false, showDraw:{view:'main'}, showEvents:true}, {}, r=>r.calls==='closeEvents()'],
]
const cases=[
 ['Pets vet overlay open -> closes facility only', {...base, showPets:true, petsSubScreen:'vetdirectory', selectedFacility:{id:1}}, null,null, r=>r.calls==='setSelectedFacility(null)'],
 ['Pets sub page -> petsSubBack (to origin)', {...base, showPets:true, petsSubScreen:'vetdirectory'}, null,null, r=>r.calls==='petsSubBack()'],
 ['Home, search open', {...base}, ()=>{return true}, null, r=>r.r===true],
 ['Home, directory open', {...base}, ()=>true, null, r=>r.r===true],
 ['Home tab, Tüm hizmetler layer open -> homeBackRef consumes it (true, no other close)', {...base}, ()=>true, null, r=>r.r===true && r.calls===''],
 ['Home, nothing open -> exit (root)', {...base}, ()=>false, null, r=>r.r===false],
 ['Profile, legal/dirty handled by guard', {...base, activeTab:'profile'}, null, {back:()=>true}, r=>r.r===true && !r.calls.includes('setActiveTab')],
 ['Profile, clean -> Home tab', {...base, activeTab:'profile'}, null, {back:()=>false}, r=>r.calls.includes("setActiveTab(\"home\")")],
 ['Pets vet profile -> closes profile first', {...base, showPets:true, petsSubScreen:'vetdirectory', selectedFacility:{id:1}}, null,null, r=>r.calls==='setSelectedFacility(null)'],
 ['Events -> closeEvents (clears district)', {...base, showEvents:true}, null,null, r=>r.calls==='closeEvents()'],
 ['Events detail open -> closes ONLY the detail', {...base, showEvents:true, openedEvent:{id:1}}, null,null, r=>r.calls==='setOpenedEvent(null)'],
 ['Events detail closed -> closes module', {...base, showEvents:true, openedEvent:null}, null,null, r=>r.calls==='closeEvents()'],
 ['Event opened from the Home banner -> back to Home, not the list', {...base, showEvents:true, openedEvent:{id:1}, eventFromHome:true}, null,null, r=>r.calls==='closeEvents()'],
 ['Duty -> closeDutyList (clears region)', {...base, showDutyList:true}, null,null, r=>r.calls==='closeDutyList()'],
 ['Notifs -> closeNotifs (marks read)', {...base, showNotifs:true}, null,null, r=>r.calls==='closeNotifs()'],
 ['Beach -> closeExploreBeach', {...base, showExploreBeach:true}, null,null, r=>r.calls==='closeExploreBeach()'],
 ['Module open while home hook would fire: module wins', {...base, showEvents:true}, ()=>{throw new Error('home hook called')}, null, r=>r.calls==='closeEvents()'],
]
let bad=0
for (const [n,st,refs,ok] of cases4){ let r; try{ r=run(st,null,null,refs) }catch(e){ r={r:'THREW '+e.message,calls:''} } const pass=ok(r); if(!pass)bad++; console.log((pass?'PASS ':'FAIL ')+n+'  -> '+r.r+' | '+r.calls) }
for (const [n,st,h,p,ok] of cases){ let r; try{ r=run(st,h,p) }catch(e){ r={r:'THREW '+e.message,calls:''} } const pass=ok(r); if(!pass)bad++; console.log((pass?'PASS ':'FAIL ')+n+'  -> '+r.r+' | '+r.calls) }
// HomeScreen's own backRef body (what homeBackRef.current runs): proven against the state it reads,
// so "Home consumed it" above is also true of the real handler, not only of a stub.
const HOME=path.join(__dirname,'..','screens','HomeScreen.js')
const hsrc=fs.readFileSync(HOME,'utf8')
const HANCHOR='backRef.current = () => {'
const hs=hsrc.indexOf(HANCHOR)
if(hs===-1){ console.error('back chain: HomeScreen backRef anchor not found: '+HANCHOR); process.exit(1) }
let hi=hs+HANCHOR.length-1, hd=0, hj=hi
for(;hj<hsrc.length;hj++){ if(hsrc[hj]==='{')hd++; else if(hsrc[hj]==='}'){hd--; if(!hd)break} }
const hbody=hsrc.slice(hi+1,hj)
if(!/return false\s*$/.test(hbody)){ console.error('back chain: extracted HomeScreen body is not the backRef\n'+hbody.slice(0,200)); process.exit(1) }
const hfn=new Function('ctx',`with(ctx){ ${hbody} }`)
function runHome(state){
  const calls=[]
  const ctx=new Proxy({}, {has:()=>true, get:(_,k)=>{
    if(k===Symbol.unscopables) return undefined
    if(k in state) return state[k]
    if(typeof k==='string' && /^close/.test(k)) return ()=>calls.push(k)
    return undefined }})
  return {r:hfn(ctx), calls:calls.join(' ')}
}
// EventFormScreen's own backRef body (what eventFormBackRef.current runs): the layers inside the add form close in this order, innermost first,
// and only then does the form itself close (requestClose). cancelAsk must close BEFORE the sent / fix layer it was opened from.
const FORM=path.join(__dirname,'..','screens','EventFormScreen.js')
const fsrc=fs.readFileSync(FORM,'utf8')
const FANCHOR='backRef.current = () => {'
const fs0=fsrc.indexOf(FANCHOR)
if(fs0===-1){ console.error('back chain: EventFormScreen backRef anchor not found: '+FANCHOR); process.exit(1) }
let fi=fs0+FANCHOR.length-1, fd=0, fj=fi
for(;fj<fsrc.length;fj++){ if(fsrc[fj]==='{')fd++; else if(fsrc[fj]==='}'){fd--; if(!fd)break} }
const fbody=fsrc.slice(fi+1,fj)
if(!/requestClose\(\)\s*return true\s*$/.test(fbody)){ console.error('back chain: extracted form body is not the backRef\n'+fbody.slice(0,200)); process.exit(1) }
const ffn=new Function('ctx',`with(ctx){ ${fbody} }`)
function runForm(state){
  const calls=[]
  const ctx=new Proxy({}, {has:()=>true, get:(_,k)=>{
    if(k===Symbol.unscopables) return undefined
    if(k in state) return state[k]
    if(k==='requestClose') return ()=>calls.push('requestClose')
    if(typeof k==='string' && /^set/.test(k)) return (...a)=>calls.push(k+'('+a.map(x=>JSON.stringify(x)).join(',')+')')
    return undefined }})
  return {r:ffn(ctx), calls:calls.join(' ')}
}
const formCases=[
 ['Form: block sheet open over the sent layer -> closes the sheet only', {block:{kind:'brake'}, layer:'sent', cancelAsk:false}, r=>r.r===true && r.calls==='setBlock(null)'],
 ['Form: cancel confirm open over the sent layer -> closes the confirm, NOT the layer', {block:null, cancelAsk:true, layer:'sent'}, r=>r.r===true && r.calls==='setCancelAsk(false)'],
 ['Form: cancel confirm open over the fix layer -> closes the confirm, NOT the layer', {block:null, cancelAsk:true, layer:'fix'}, r=>r.r===true && r.calls==='setCancelAsk(false)'],
 ['Form: sent / fix layer, nothing above it -> the form closes', {block:null, cancelAsk:false, layer:'sent'}, r=>r.r===true && r.calls==='requestClose'],
 ['Form: a sheet open, no layer -> closes the sheet', {block:null, cancelAsk:false, layer:null, sheet:'photos'}, r=>r.r===true && r.calls==='setSheet(null)'],
 ['Form: nothing open -> the form closes', {block:null, cancelAsk:false, layer:null, sheet:null}, r=>r.r===true && r.calls==='requestClose'],
]
for (const [n,st,ok] of formCases){ let r; try{ r=runForm(st) }catch(e){ r={r:'THREW '+e.message,calls:''} } const pass=ok(r); if(!pass)bad++; console.log((pass?'PASS ':'FAIL ')+n+'  -> '+r.r+' | '+r.calls) }
const homeCases=[
 ['HomeScreen backRef: Tüm hizmetler open -> closeAllServices, true', {allServicesOpen:true}, r=>r.r===true && r.calls==='closeAllServices'],
 ['HomeScreen backRef: search open -> closeSearch only', {searchOpen:true}, r=>r.r===true && r.calls==='closeSearch'],
 ['HomeScreen backRef: directory open -> closeFacilityList', {showFacilityList:true}, r=>r.r===true && r.calls==='closeFacilityList'],
 ['HomeScreen backRef: gate directory (forceFacilityList) -> not consumed', {showFacilityList:true, forceFacilityList:true}, r=>r.r===false && r.calls===''],
 ['HomeScreen backRef: directory opened OVER Tüm hizmetler (health tile / deep link) -> closes the directory first, page stays', {allServicesOpen:true, showFacilityList:true}, r=>r.r===true && r.calls==='closeFacilityList'],
 ['HomeScreen backRef: nothing open -> false (exit chain continues)', {}, r=>r.r===false && r.calls===''],
]
for (const [n,st,ok] of homeCases){ let r; try{ r=runHome(st) }catch(e){ r={r:'THREW '+e.message,calls:''} } const pass=ok(r); if(!pass)bad++; console.log((pass?'PASS ':'FAIL ')+n+'  -> '+r.r+' | '+r.calls) }
// Organiser review (slice 4): the listener bodies of A2 (menu -> sheet -> A2, nothing while a decision runs) and of a sheet that sits straight on a screen
// (A1's Remove sheet, the Events tab's Remove / Delete sheets). Android back reaches the Modal's own onRequestClose; the iOS edge swipe goes only through
// these listeners, so they must close ONE layer per press and none while locked.
function orgBody(file, anchor){
  const src=fs.readFileSync(path.join(__dirname,'..',file),'utf8')
  const st=src.indexOf(anchor)
  if(st===-1){ console.error('back chain: '+file+' anchor not found: '+anchor); process.exit(1) }
  let i=st+anchor.length-1, d=0, j=i
  for(;j<src.length;j++){ if(src[j]==='{')d++; else if(src[j]==='}'){d--; if(!d)break} }
  const body=src.slice(i+1,j)
  if(!/return true\s*$/.test(body)){ console.error('back chain: extracted '+file+' body is not the listener\n'+body.slice(0,200)); process.exit(1) }
  return new Function('ctx',`with(ctx){ ${body} }`)
}
function runOrg(fn, state){
  const calls=[]
  const ctx=new Proxy({}, {has:()=>true, get:(_,k)=>{
    if(k===Symbol.unscopables) return undefined
    if(k==='live') return {current:{...state, close:()=>calls.push('close')}}
    if(typeof k==='string' && (/^set/.test(k) || k==='onClose')) return (...a)=>calls.push(k+'('+a.map(x=>JSON.stringify(x)).join(',')+')')
    return undefined }})
  return {r:fn(ctx), calls:calls.join(' ')}
}
const detailFn=orgBody('components/admin/OrganiserReviewDetail.js','const sub = addBackListener(() => {')
const sheetFn=orgBody('components/admin/useOrganiserSheetBack.js','const sub = addBackListener(() => {')
const orgCases=[
 ['Review A2: menu open (sheet too) -> closes the menu only', detailFn, {menu:true, sheet:'delete', locked:false}, r=>r.r===true && r.calls==='setMenu(false)'],
 ['Review A2: a sheet open -> closes the sheet, A2 stays', detailFn, {menu:false, sheet:'fix', locked:false}, r=>r.r===true && r.calls==='setSheet(null)'],
 ['Review A2: nothing open -> A2 closes', detailFn, {menu:false, sheet:null, locked:false}, r=>r.r===true && r.calls==='onClose()'],
 ['Review A2: a decision runs -> back does nothing but is consumed', detailFn, {menu:true, sheet:'fix', locked:true}, r=>r.r===true && r.calls===''],
 ['Review sheet on a screen: back closes the sheet only', sheetFn, {locked:false}, r=>r.r===true && r.calls==='close'],
 ['Review sheet on a screen: a decision runs -> nothing, consumed (the screen underneath stays)', sheetFn, {locked:true}, r=>r.r===true && r.calls===''],
]
for (const [n,fn,st,ok] of orgCases){ let r; try{ r=runOrg(fn,st) }catch(e){ r={r:'THREW '+e.message,calls:''} } const pass=ok(r); if(!pass)bad++; console.log((pass?'PASS ':'FAIL ')+n+'  -> '+r.r+' | '+r.calls) }
console.log(bad?`back chain: ${bad} of ${cases4.length+cases.length+homeCases.length+formCases.length+orgCases.length} FAILED`:`back chain: OK (${cases4.length+cases.length+homeCases.length+formCases.length+orgCases.length}/${cases4.length+cases.length+homeCases.length+formCases.length+orgCases.length})`)
if(bad) process.exit(1)
