'use strict';
// node tests/ethnicfit.js
// Dec 22 2026, agent feedback: a skin care brand for Indian skin was
// offered for an athlete. The night never picks a product sold by ethnicity.
const assert = require('assert');
const fs = require('fs'); const path = require('path');
const PF = require('../server/services/poorFit');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; console.log('PASS ' + m); };
const R = (name, category = '') => PF.reason({ name, category, lane: 'social', sport: 'Football' });
ok(/one ethnicity/.test(R('Glow for Indian Skin') || ''), 'a brand named for Indian skin is never picked');
ok(/one ethnicity/.test(R('Kulfi', 'skincare for South Asian skin') || ''), '  nor one whose category says so');
ok(/one ethnicity/.test(R('Melanin Essentials') || ''), '  nor a melanin brand');
ok(/one ethnicity/.test(R('Skincare for Brown Skin') || ''), '  nor skin care for brown skin');
ok(R('Black Bear Diner', 'restaurant') === null, 'a diner with "Black" in its name is still fine');
ok(R('Indian Motorcycle', 'auto') === null, '  and so is Indian Motorcycle');
ok(R('Asian Fusion Bistro', 'restaurant') === null, '  and an Asian fusion restaurant');
const J = fs.readFileSync(path.join(__dirname, '..', 'server', 'services', 'fitJudge.js'), 'utf8');
const B = fs.readFileSync(path.join(__dirname, '..', 'server', 'services', 'proBrands.js'), 'utf8');
ok(/a product made for one ethnicity or skin type/.test(J), 'the fit judge scores one a 1');
ok(/Never a product made for one ethnicity, skin type or heritage/.test(B), 'the national brand picker never names one');
const Q = fs.readFileSync(path.join(__dirname, '..', 'server', 'jobs', 'outreachQueue.js'), 'utf8');
ok(/if \(!_request\) \{\n        const _pf = PF\.reason\(/.test(Q), 'an agent can still ask for one by name');
console.log(`ethnicfit: ${n} passed`);
