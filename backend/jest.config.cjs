'use strict';
const {native}=require('./testUtils/nativeTestInventory.cjs');
module.exports={testEnvironment:'node',testMatch:['**/?(*.)+(spec|test).[jt]s?(x)'],testPathIgnorePatterns:['/node_modules/','/__mocks__/',...native.map(name=>'/unit/'+name+'\\.test\\.js$')]};
