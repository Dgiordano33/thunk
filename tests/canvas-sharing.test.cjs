/* eslint-disable @typescript-eslint/no-require-imports */
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs/promises');const path=require('node:path');const os=require('node:os');const ts=require('typescript');const Module=require('node:module');
require.extensions['.ts']=(module,filename)=>module._compile(ts.transpileModule(require('node:fs').readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,filename);
const resolve=Module._resolveFilename;Module._resolveFilename=function(request,...rest){if(request.startsWith('@/'))request=path.join(__dirname,'..',request.slice(2)+'.ts');return resolve.call(this,request,...rest);};

test('each grant resolves one canvas and identity and revocation clears active leases', async t => {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'canvas-grants-'));
    t.after(() => fs.rm(temporary, { recursive: true, force: true }));
    process.env.THUNK_DATA_DIR = temporary;
    process.env.THUNK_TRUSTED_HOSTS = 'thunk.test';
    process.env.THUNK_TRUSTED_USER = 'owner@test';
    const { manage, authorize, changes } = require('../lib/board/sharing.ts');
    const { touch, participants } = require('../lib/board/human-presence.ts');
    const tokenOf = result => new URL(result.url).pathname.split('/').pop();
    const token = tokenOf(await manage('project', 'first', 'a@test'));
    const second = tokenOf(await manage('project', 'second', 'b@test'));
    const headers = new Headers({ host: 'thunk.test', 'tailscale-user-login': 'a@test' });
    assert.equal((await authorize(headers, token)).boardId, 'first');
    await assert.rejects(authorize(headers, second), /access ended/);
    await assert.rejects(authorize(new Headers({ host: 'thunk.test' }), token), /access ended/);
    headers.set('origin', 'https://other.test');
    await assert.rejects(authorize(headers, token), /access ended/);
    headers.delete('origin');
    touch(temporary, token, 'a@test', 'tab').editing = 'card';
    let ended = false;
    changes.once(token, () => { ended = true; });
    await manage('project', 'first', null);
    assert.equal(ended, true);
    assert.equal(participants(temporary).length, 0);
    await assert.rejects(authorize(headers, token), /access ended/);
});
