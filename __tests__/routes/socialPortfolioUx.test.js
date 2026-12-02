jest.mock('../../models/Portfolio', () => ({find:jest.fn(),countDocuments:jest.fn()}));
const request=require('supertest');
const express=require('express');
const Portfolio=require('../../models/Portfolio');
const cache=require('../../utils/cache');
const app=express();app.use(express.json());app.use('/api/social',require('../../routes/social'));
const publicApp=express();publicApp.use('/api/social/portfolio',require('../../routes/publicPortfolio'));
beforeEach(()=>{cache.clear();jest.clearAllMocks();const chain={select:jest.fn(),sort:jest.fn(),limit:jest.fn(),skip:jest.fn(),lean:jest.fn().mockResolvedValue([])};for(const key of ['select','sort','limit','skip'])chain[key].mockReturnValue(chain);Portfolio.find.mockReturnValue(chain);Portfolio.countDocuments.mockResolvedValue(0);});
test('public empty portfolio is a successful response, not a missing cache helper exception',async()=>{
 const response=await request(app).get('/api/social/portfolio/012345678901234567890123');
 expect(response.status).toBe(200);expect(response.body.items).toEqual([]);expect(response.body.total).toBe(0);
});
test('portfolio cache helpers support hits and scoped invalidation',async()=>{
 const load=jest.fn().mockResolvedValue({items:[]});const {remember,delPrefix}=cache;
 await remember('portfolio:provider:all',300,load);await remember('portfolio:provider:all',300,load);expect(load).toHaveBeenCalledTimes(1);
 cache.set('other:key',42);delPrefix('portfolio:provider:');await remember('portfolio:provider:all',300,load);expect(load).toHaveBeenCalledTimes(2);expect(cache.get('other:key')).toBe(42);
});
test('production router exposes published portfolio without enabling legacy social writes',async()=>{
 const response=await request(publicApp).get('/api/social/portfolio/012345678901234567890123');
 expect(response.status).toBe(200);expect(response.body.items).toEqual([]);
 expect(Portfolio.find).toHaveBeenCalledWith({provider:'012345678901234567890123',status:'published'});
 const projection=Portfolio.find.mock.results[0].value.select.mock.calls[0][0];
 for(const field of ['orderId','likedBy','location.address'])expect(projection).not.toContain(field);
 expect((await request(publicApp).post('/api/social/portfolio')).status).toBe(404);
});
test.each(['me','invalid','012345678901234567890123?limit=0','012345678901234567890123?limit=100000','012345678901234567890123?offset=-1','012345678901234567890123?category[$ne]=x'])(
 'public portfolio rejects malformed identifiers and filters: %s',async path=>{
 expect((await request(publicApp).get('/api/social/portfolio/'+path)).status).toBe(422);
 expect(Portfolio.find).not.toHaveBeenCalled();
});
test('public portfolio is registered in the production entrypoint',()=>{
 const source=require('fs').readFileSync(require('path').join(__dirname,'../../server.js'),'utf8');
 expect(source).toContain("safeUse('/api/social/portfolio', loadRoute('publicPortfolio', './routes/publicPortfolio'), 'publicPortfolio')");
});
