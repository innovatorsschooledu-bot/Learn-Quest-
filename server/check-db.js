// Run this once to test your MongoDB Atlas connection: MONGODB_URI="mongodb+srv://..." node check-db.js
// It writes one test record, reads it back, runs the same kinds of queries the admin panel uses, then deletes it.
'use strict';
const { MongoClient } = require('mongodb');
const uri = process.env.MONGODB_URI, dbName = process.env.MONGODB_DB || 'learnquest';
if (!uri) { console.error('Set MONGODB_URI first.'); process.exit(1); }
const step = (ok, msg) => console.log((ok ? 'PASS  ' : 'FAIL  ') + msg);
(async () => {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  try {
    await client.connect(); await client.db('admin').command({ ping: 1 }); step(true, 'Connected to Atlas');
    const col = client.db(dbName).collection('children'), id = 'check' + Date.now().toString(16).padEnd(27, '0');
    const now = Date.now();
    await col.insertOne({ _id: id, name: 'CheckKid', year: 2, stars: 5, answered: 10, correct: 8, last_seen: now, first_seen: now, consent_at: now }); step(true, 'Wrote a test record');
    step(!!(await col.findOne({ _id: id })), 'Read it back');
    step((await col.find({ name: { $regex: 'check', $options: 'i' } }).toArray()).length >= 1, 'Search by name works');
    const [t] = await col.aggregate([{ $group: { _id: null, n: { $sum: 1 }, answered: { $sum: '$answered' } } }]).toArray(); step(t && t.n >= 1, 'Totals query works');
    await col.updateOne({ _id: id }, { $set: { note: 'ok' } }); step((await col.findOne({ _id: id })).note === 'ok', 'Update works');
    await col.deleteOne({ _id: id }); step(!(await col.findOne({ _id: id })), 'Deleted the test record');
    console.log('\nAll good: the admin server can use this database.');
  } catch (e) {
    step(false, e.message);
    console.log('\nCommon causes: wrong password in the string, your IP not allowed in Atlas Network Access, or special characters in the password that need URL-encoding.');
    process.exitCode = 1;
  } finally { await client.close(); }
})();
