const { classifyWebResult } = require('../../discovery/webResultType');
const { normalizeBrave } = require('../../discovery/braveSource');
test.each([
 ['https://pkt.pl/hydraulik/nowy-targ','22 firmy w okolicy','directory'],
 ['https://www.rynekinstalacyjny.pl/uslugi/nowy-targ','Zlecenia, Oferty, Wyceny','job_listing'],
 ['https://firma.pl/blog/naprawa','Jak naprawić kran','article'],
 ['https://firma.pl/','Hydraulik Nowy Targ','web_result'],
])('classifies %s independently of a search title looking like a company', (url,title,type) => expect(classifyWebResult(new URL(url),title)).toBe(type));
test('raw search hits retain resource classification instead of pretending to be companies', () => {
 const results=normalizeBrave({web:{results:[{url:'https://pkt.pl/hydraulik/nowy-targ',title:'Hydraulik Nowy Targ — 22 firmy',description:'Hydraulik Nowy Targ'}]}},{city:{label:'Nowy Targ'},category:{label:'Hydraulika',pattern:/hydraulik/}});
 expect(results[0].listingType).toBe('directory');expect(results[0].phone).toBeNull();
});
