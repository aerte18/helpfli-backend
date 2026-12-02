jest.mock('../../models/Portfolio', () => ({find:jest.fn(),countDocuments:jest.fn()}));
const request=require('supertest');
const express=require('express');
const Portfolio=require('../../models/Portfolio');
const cache=require('../../utils/cache');
const app=express();app.use(express.json());app.use('/api/social',require('../../routes/social'));
beforeEach(()=>{cache.clear();jest.clearAllMocks();const chain={sort:jest.fn(),limit:jest.fn(),skip:jest.fn().mockResolvedValue([])};chain.sort.mockReturnValue(chain);chain.limit.mockReturnValue(chain);Portfolio.find.mockReturnValue(chain);Portfolio.countDocuments.mockResolvedValue(0);});
test('public empty portfolio is a successful response, not a missing cache helper exception',async()=>{
 const response=await request(app).get('/api/social/portfolio/012345678901234567890123');
 expect(response.status).toBe(200);expect(response.body.items).toEqual([]);expect(response.body.total).toBe(0);
});
test('portfolio cache helpers support hits and scoped invalidation',async()=>{
 const load=jest.fn().mockResolvedValue({items:[]});const {remember,delPrefix}=cache;
 await remember('portfolio:provider:all',300,load);await remember('portfolio:provider:all',300,load);expect(load).toHaveBeenCalledTimes(1);
 cache.set('other:key',42);delPrefix('portfolio:provider:');await remember('portfolio:provider:all',300,load);expect(load).toHaveBeenCalledTimes(2);expect(cache.get('other:key')).toBe(42);
});
