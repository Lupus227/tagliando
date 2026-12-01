// One persistent counter for the entire first staging experiment.
const LIMIT=3;

export class SemanticPaperBudget {
  constructor(state){
    this.sql=state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS budget (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      used INTEGER NOT NULL CHECK (used BETWEEN 1 AND 3)
    )`);
  }

  fetch(request){
    if(request.method!=='POST' || new URL(request.url).pathname!=='/reserve')
      return new Response(null,{status:405});
    // One atomic SQLite statement. A lost reply can burn a permit but cannot
    // cause a retry or a second inference on the same permit.
    const rows=this.sql.exec(`INSERT INTO budget (id, used) VALUES (1, 1)
      ON CONFLICT(id) DO UPDATE SET used = used + 1 WHERE used < ?
      RETURNING used`,LIMIT).toArray();
    return new Response(null,{status:rows.length===1 ? 201 : 429});
  }
}
