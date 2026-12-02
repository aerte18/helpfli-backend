const {detectChosenPathFromText,wantsProviders,groundConciergeAvailability,computeUiPhase}=require('../../../ai/utils/orderConciergeSync');
test('an explicit search request does not need a second choice screen',()=>{
 const text='Chcę teraz zobaczyć listę lub mapę hydraulików';
 expect(wantsProviders(text)).toBe(true);expect(detectChosenPathFromText(text)).toBe('providers');
 expect(computeUiPhase({chosenPath:'providers',draft:{missing:[]},userMessageCount:1})).toBe('providers');
});
test('provider and choice messages do not promise unconfirmed availability',()=>{
 for(const uiPhase of ['providers','choose_action']) {
  const result=groundConciergeAvailability({uiPhase,reply:'Hydraulicy dostępni na jutro'});
  expect(result.reply).not.toContain('dostępni na jutro');expect(result.reply).toMatch(/potwierdz/);
 }
});
test('safety diagnostics and clarification questions remain untouched',()=>{
 expect(groundConciergeAvailability({uiPhase:'providers',diagnosticFlow:{danger:true},reply:'Nie dotykaj przewodów'}).reply).toBe('Nie dotykaj przewodów');
 expect(groundConciergeAvailability({uiPhase:'clarify',reply:'W jakim mieście?'}).reply).toBe('W jakim mieście?');
});
test('pricing and DIY choices are not overwritten by incidental location wording',()=>{
 expect(detectChosenPathFromText('Ile kosztuje naprawa w okolicy?')).toBe('pricing');
 expect(detectChosenPathFromText('Spróbuję sam (DIY)')).toBe('diy');
});
