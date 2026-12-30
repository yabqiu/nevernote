const { chromium } = require('playwright'),
  fs = require('fs'),
  assert = require('assert');
(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  try {
    const p = await b.newPage();
    await p.evaluate(() => { window.appVersion = '0.1.3'; window.buildTime = '2026-12-21 12:00:00 CST'; });
    p.setDefaultTimeout(3000);
    p.on('pageerror', console.error);
    await p.evaluate(
      () =>
        (window.ipc = {
          notes: {},
          postMessage(m) {
            const v = JSON.parse(m);
            if (v.op === 'editorMenuState') { window.menuState = v.state; return; }
            window.last = v;
            if (['preferences', 'setPreferences'].includes(v.op)) {
              if (v.prefs) this.prefs = v.prefs;
              queueMicrotask(() => receive({ op: v.op, data: this.prefs || {} }));
              return;
            }
            if (v.op.startsWith('backup')) {
              this.backup ||= {folder:'/backups', policy:{enabled:false,plaintext:false,frequency:'daily',recent:7,weekly:4,monthly:6}, count:0};
              if (v.op==='backupSettings') this.backup.policy=v.policy;
              if (v.op==='backupChoose') Object.assign(this.backup,{folder:'/custom/backups',custom:true});
              if (v.op==='backupNow') Object.assign(this.backup,{last:Date.now(),size:123456,count:1});
              queueMicrotask(()=>receive({op:'backupStatus',data:this.backup}));
              return;
            }
            if(v.op==='s3Refresh'){
              if(this.workspace)queueMicrotask(()=>receive({op:'s3State',data:this.workspace}));
              return;
            }
            if(v.op==='s3Draft'){
              if(this.workspace)this.workspace.config=v;
              return;
            }
            if (v.op==='s3Test') {
              queueMicrotask(()=>receive({op:v.op,data:{listed:true,written:true,read:true,cleaned:true}}));
              return;
            }
            if (['s3SaveKeys','s3ForgetKeys','s3Sync'].includes(v.op)) {
              const data={uploaded:0,downloaded:0};
              queueMicrotask(()=>receive({op:v.op==='s3Sync'?'s3Done':v.op,data}));
              return;
            }
            if (v.op === 'vaultPrepare') {
              queueMicrotask(() => receive({op:v.op,data:{recovery:'test-key'}}));
              return;
            }
            if (v.op === 'formatCode') {
              window.formatRequest = v;
              return;
            }
            if (v.op === 'exportFolder') {
              queueMicrotask(()=>receive({op:'exportResult',data:{folder:'/test/notes'}}));
              return;
            }
            if (v.op === 'exportBegin' || v.op === 'exportNote') {
              if (v.op === 'exportBegin') window.exportFiles = [];
              if (v.file) {
                window.exported = v;
                window.exportFiles.push(v.file);
              }
              queueMicrotask(()=>receive({op:'exportResult',data:{done:v.last,path:'test',files:v.titles?.map(title=>title+'.'+v.format)}}));
              return;
            }
            if (v.op === 'saveAttachment') { window.attachment = v; return; }
            if (v.op === 'resolveImages') {
              window.paths = v.paths;
              queueMicrotask(() => window.markdownReply(v.paths.map(()=>window.images || {}),true));
              return;
            }
            if (v.op === 'openNote') {
              window.opened = v;
              return;
            }
            if (v.op === 'save') Object.assign(this.notes, v.notes);
            if (v.op === 'search') {
              const matches = Object.keys(this.notes).filter((k) =>
                !this.notes[k].deleted &&
                v.titles.every(t => this.notes[k].title.toLowerCase().includes(t)) &&
                v.words.every(t => ['title', 'tags', 'text'].some(field =>
                  this.notes[k][field]?.toLowerCase().includes(t),
                )),
              );
              queueMicrotask(() => receive({ op: 'search', data: { query: v.query, matches } }));
              return;
            }
            queueMicrotask(() => receive({ op: v.op, data: v.op === 'load' ? {} : null }));
          },
        }),
    );
    await p.context().setOffline(true);
    await p.evaluate(() => window.nativeEditorMenu = true);
    if (process.env.NEVERNOTE_WINDOWS_UI) await p.evaluate(() => window.nevernoteWindows = true);
    p.setDefaultTimeout(6000);
    await p.setContent(
      fs
        .readFileSync('src/index.html', 'utf8')
        .replace('/*bundle*/', () => fs.readFileSync('src/bundle.js', 'utf8')),
    );
    if (process.env.NEVERNOTE_WINDOWS_UI) {
      await p.evaluate(() => setWindowList([[null,'Nevernote'],['a','Demo'],['b','Demo']]));
      assert.deepEqual(await p.locator('#winWindows option').allTextContents(), ['Windows','✓ Nevernote','Demo','Demo']);
      await p.selectOption('#winWindows', JSON.stringify('b'));
      assert.deepEqual(await p.evaluate(() => window.last), {op:'activateWindow', key:'b'});
      await p.evaluate(() => setWindowList([[null,'Nevernote'],['b','Renamed']]));
      assert.deepEqual(await p.locator('#winWindows option').allTextContents(), ['Windows','✓ Nevernote','Renamed']);
      await p.click('#winSettings');
      assert(await p.isVisible('#preferences'));
      await p.click('#prefClose');
      assert.equal(await p.locator('#winFile option[value="backup"]').count(),1);
      await p.selectOption('#winFile', 'open');
      assert.equal(await p.evaluate(()=>window.last.action), 'open');
      await p.keyboard.press('Control+,');
      assert(await p.isVisible('#preferences'));
      await p.click('#prefClose');
    } else assert(await p.isHidden('#winActions'));
    await p.evaluate(()=>{document.body.inert=true;receive({op:'vaultLocked',error:'Enter your master password.'})});
    const waitForWorkspaceMenus = ready => p.waitForFunction(expected => {
      if (!window.nevernoteWindows) return window.menuState?.ready === expected;
      return ['#winSettings', '#winView', ...['new','import','export','backup']
        .map(key => '#winFile option[value="' + key + '"]')]
        .every(selector => document.querySelector(selector).disabled === !expected);
    }, ready);
    await waitForWorkspaceMenus(false);
    await p.fill('#vaultOld','partial');
    await p.waitForFunction(() => window.nevernoteWindows
      ? document.querySelector('#vaultDialog #winHelp:enabled') : window.menuState.help);
    if (process.env.NEVERNOTE_WINDOWS_UI) await p.selectOption('#winHelp', 'documentation');
    else await p.evaluate(() => editorCommand('documentation'));
    await p.waitForSelector('#documentation');
    await p.click('#guideClose');
    await p.waitForFunction(() => document.activeElement.id === 'vaultOld');
    assert.equal(await p.inputValue('#vaultOld'), 'partial');
    await p.click('#useRecovery');
    await waitForWorkspaceMenus(false);
    assert(await p.isVisible('#vaultKey'));
    await p.click('#useRecovery');
    await p.emulateMedia({reducedMotion:process.env.NEVERNOTE_WINDOWS_UI ? 'reduce' : 'no-preference'});
    for (let attempt = 0; attempt < 2; attempt++) {
      await p.fill('#vaultOld','wrong');
      const shaking = await p.evaluate(() => {
        receive({op:'vaultUnlock',error:'Wrong password, recovery key or damaged data'});
        const input = document.getElementById('vaultOld');
        return [document.getElementById('vaultForm').getAnimations().length,
          document.activeElement === input, input.selectionStart, input.selectionEnd];
      });
      assert.deepEqual(shaking, [process.env.NEVERNOTE_WINDOWS_UI ? 0 : 1,true,0,5]);
    }
    assert(await p.isVisible('#vaultDialog'));
    assert.match(await p.innerText('#vaultError'),/^Wrong password/);
    assert.equal(await p.getAttribute('#vaultOld','aria-invalid'),'true');
    assert(await p.isEnabled('#vaultOld'));
    await p.evaluate(() => {
      window.unlockAnimations = [];
      document.addEventListener('animationstart', e => window.unlockAnimations.push(e.animationName));
    });
    await p.fill('#vaultOld','test master password');
    assert.equal(await p.getAttribute('#vaultOld','aria-invalid'),null);
    assert.equal(await p.textContent('#vaultError'),'');
    await p.evaluate(()=>receive({op:'vaultUnlock',security:{encrypted:true}}));
    await p.waitForSelector('#vaultDialog',{state:'hidden'});
    await waitForWorkspaceMenus(true);
    const unlockAnimations = await p.evaluate(() => window.unlockAnimations);
    for (const name of ['unlockCard','unlockFade','workspaceEnter'])
      assert.equal(unlockAnimations.includes(name), !process.env.NEVERNOTE_WINDOWS_UI, name);
    await p.emulateMedia({reducedMotion:'no-preference'});
    assert.equal(await p.inputValue('#vaultOld'),'');
    assert(await p.isVisible('#overview'));
    assert(await p.isHidden('#notePane'));
    assert.equal(await p.innerText('#totalNotes'), '0');
    assert.equal(await p.locator('#list b').count(), 0);
    await p.evaluate(() => noteChanges({
      a:{title:'Alpha',time:1,text:'',tags:'Dev, dev, Tools'},
      b:{title:'Beta',time:2,text:'',tags:'DEV'},
      c:{title:'Gamma',time:3,text:'',tags:''},
      d:{deleted:true,time:4}
    }));
    assert.deepEqual(await p.locator('#overview dd').allTextContents(), ['3','2','1']);
    assert.equal(await p.innerText('#topTags button:first-child small'),'2');
    await p.click('#topTags button:first-child');
    assert.equal(await p.locator('#list b').count(),2);
    await p.click('#list b:text-is("Alpha")');
    assert(await p.isHidden('#overview'));
    assert.equal(await p.inputValue('#title'),'Alpha');
    await p.click('#count');
    assert(await p.isVisible('#overview'));
    assert.equal((await p.inputValue('#search')).toLowerCase(),'#dev');
    assert.equal(await p.locator('#list .active').count(),0);
    await p.evaluate(() => noteChanges(Object.fromEntries(Array.from({length:40}, (_,i) =>
      ['test'+i, {title:'Test '+i,time:10+i,text:'',tags:'Dev'}]))));
    await p.click('#list b:text-is("Alpha")');
    await p.click('#edit');
    const pos = await p.locator('#list').evaluate(el=>el.scrollTop);
    assert(pos>0);
    await p.keyboard.press('Meta+1');
    assert(await p.isVisible('#overview'));
    assert.equal(await p.locator('#list').evaluate(el=>el.scrollTop),pos);
    assert.equal((await p.inputValue('#search')).toLowerCase(),'#dev');
    await p.click('#clearSearch');
    await p.click('#list b:text-is("Alpha")');
    await p.evaluate(() => receive({op:'load',data:{}}));
    await p.waitForSelector('#bar',{state:'hidden'});
    assert(await p.isVisible('#noteDates'));
    assert.equal(await p.locator('#del').count(), 0);
    assert(await p.isHidden('#state'));
    await p.click('#edit');
    await p.evaluate(() => {
      const post = window.ipc.postMessage;
      window.ipc.postMessage = () => {};
      document.querySelector('#edit').append('x');
      document.querySelector('#edit').dispatchEvent(new Event('input'));
      window.ipc.postMessage = post;
    });
    await p.waitForSelector('#state');
    assert.equal(await p.innerText('#state'), 'Saving…');
    await p.evaluate(() => receive({op:'save',error:'Save failed'}));
    assert.match(await p.innerText('#errorToasts'), /Save failed/);
    await p.evaluate(() => receive({op:'save'}));
    assert(await p.isVisible('#errorToasts button'));
    await p.click('#errorToasts button');
    assert(await p.isHidden('#errorToasts'));
    assert(await p.isHidden('#state'));
    await p.click('#title');
    const titleTop = (await p.locator('#title').boundingBox()).y;
    const paneBox = await p.locator('#notePane').boundingBox();
    const topBox = await p.locator('#noteTop').boundingBox();
    assert.deepEqual([topBox.x-paneBox.x,topBox.y-paneBox.y,topBox.height,titleTop-topBox.y-topBox.height],[16,10,36,10]);
    for (const target of ['#title', '#pickTag', '#search']) {
      await p.click('#edit');
      await p.waitForSelector('#bar:not([hidden])');
      assert(await p.isHidden('#noteDates'));
      assert((await p.locator('#bar').boundingBox()).y < titleTop);
      assert.equal((await p.locator('#title').boundingBox()).y, titleTop);
      await p.click(target);
      await p.waitForSelector('#bar', { state: 'hidden' });
      assert(await p.isVisible('#noteDates'));
      assert(await p.isHidden('#state'));
      assert.equal((await p.locator('#title').boundingBox()).y, titleTop);
    }
    assert.equal(await p.innerText('#searchHint'),process.env.NEVERNOTE_WINDOWS_UI ? 'Ctrl+Shift+F' : '⇧⌘F');
    await p.fill('#edit','Two words');
    await p.waitForFunction(()=>document.getElementById('noteStats').textContent === '2 words · 1 min');
    await p.evaluate(()=>getSelection().selectAllChildren(document.getElementById('edit')));
    await p.waitForFunction(()=>document.getElementById('noteStats').textContent === '9 characters selected');
    await p.click('#title');
    const setToolbar = async mode => {
      await p.evaluate(() => window.openSettings());
      await p.click('#editorTab');
      await p.selectOption('#toolbarMode', mode);
      assert.equal(await p.evaluate(() => window.ipc.prefs.toolbarMode), mode);
      await p.click('#prefClose');
    };
    await setToolbar('always');
    await p.click('#title');
    await p.waitForSelector('#bar:not([hidden])');
    assert(await p.locator('#bar').evaluate(el => el.offsetWidth < el.parentElement.clientWidth));
    assert.equal((await p.locator('#title').boundingBox()).y,titleTop);
    await setToolbar('selection');
    await p.waitForSelector('#bar',{state:'hidden'});
    await p.fill('#edit','Selected text');
    await p.evaluate(()=>getSelection().selectAllChildren(document.getElementById('edit')));
    await p.waitForSelector('#selectionTools');
    await p.click('#selectionTools [data-tool=bold]');
    assert.equal(await p.evaluate(()=>getSelection().toString()),'Selected text');
    assert.equal(await p.innerText('#edit b'),'Selected text');
    await p.click('#selectionTools [data-tool=bold]');
    assert(await p.isVisible('#noteDates'));
    assert(await p.isHidden('#bar'));
    await setToolbar('auto');
    await p.fill('#edit','Reading mode');
    await p.keyboard.press('End');
    await p.keyboard.press('Escape');
    await p.waitForSelector('#bar',{state:'hidden'});
    await p.keyboard.type('x');
    await p.waitForSelector('#bar:not([hidden])');
    await p.fill('#edit','Scrollable text\n'.repeat(80));
    await p.hover('#edit');
    await p.mouse.wheel(0,-360);
    await p.waitForSelector('#bar',{state:'hidden'});
    await p.click('#edit');
    await p.waitForSelector('#bar:not([hidden])');
    await p.fill('#edit','');
    for (const selector of ['#title', '#tags', '#search', '#edit']) {
      const field = p.locator(selector);
      assert.equal(await field.getAttribute('autocapitalize'), 'off');
      assert.equal(await field.getAttribute('autocorrect'), 'off');
      if (selector === '#tags') await p.click('#pickTag');
      await field.fill('');
      await field.pressSequentially('abc');
      assert.equal(
        selector === '#edit' ? await field.innerText() : await field.inputValue(),
        'abc',
      );
      await field.fill('');
    }
    await p.click('#edit');
    await p.keyboard.insertText('Draft');
    await p.keyboard.press('Meta+z');
    assert.equal((await p.innerText('#edit')).trim(), '');
    await p.keyboard.press('Meta+Shift+z');
    assert.equal(await p.innerText('#edit'), 'Draft');
    await p.evaluate(() => {
      const data = new DataTransfer();
      data.setData('text/html', '<b>Example</b>');
      document
        .querySelector('#edit')
        .dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        );
    });
    assert.equal(await p.innerText('#edit b'), 'Example');
    await p.keyboard.press('Meta+z');
    assert.equal(await p.innerText('#edit'), 'Draft');
    await p.click('#title');
    await p.keyboard.insertText('Title');
    await p.keyboard.press('Meta+z');
    assert.equal(await p.inputValue('#title'), '');
    await p.keyboard.press('Meta+Shift+z');
    assert.equal(await p.inputValue('#title'), 'Title');
    await p.keyboard.press('Meta+a');
    await p.keyboard.press('Meta+c');
    await p.click('#pickTag');
    await p.keyboard.press('Meta+v');
    assert.equal(await p.inputValue('#tags'), 'Title');
    await p.keyboard.press('Meta+a');
    await p.keyboard.press('Meta+x');
    assert.equal(await p.inputValue('#tags'), '');
    await p.click('#edit');
    await p.keyboard.press('Meta+a');
    await p.keyboard.press('Meta+v');
    assert.equal(await p.innerText('#edit'), 'Title');
    const editedRow = await p.locator('#list .active').elementHandle();
    await p.fill('#title', 'First');
    assert.equal(await editedRow.evaluate(row=>row.querySelector('b').textContent),'First');
    await p.click('#pickTag');
    await p.fill('#tags', 'Dev, test');
    await p.fill('#edit', '中文内容');
    assert(await editedRow.evaluate(row=>row.isConnected && row.querySelector('small').textContent==='中文内容'));
    const newNote = p.locator('#newNote');
    await p.hover('#edit');
    assert.equal(await newNote.evaluate(el=>getComputedStyle(el).opacity), '0');
    const headerPositions = () => p.locator('#count,#listSort').evaluateAll(els=>els.map(el=>el.getBoundingClientRect().x));
    const positions = await headerPositions();
    await p.hover('#search');
    assert.equal(await newNote.evaluate(el=>getComputedStyle(el).opacity), '1');
    assert.deepEqual(await headerPositions(),positions);
    await newNote.click();
    assert.equal(await p.locator('#add').count(), 0);
    assert(await p.evaluate(() => document.activeElement.id === 'title'));
    assert.equal(await p.inputValue('#title'), '');
    await p.fill('#title', 'Second');
    assert(await p.isHidden('#tags'));
    await p.click('#pickTag');
    const menu = await p.locator('#suggestions').boundingBox();
    const footer = await p.locator('#tagRow').boundingBox();
    assert(menu.y + menu.height <= footer.y + 1);
    assert(footer.y > (await p.locator('#edit').boundingBox()).y);
    await p.click('#suggestions button:has-text("Dev")');
    assert.equal(await p.innerText('#chips button:first-child'), 'Dev');
    await p.click('#chips button:first-child');
    assert.equal(await p.inputValue('#search'), '#Dev');
    await p.click('#clearSearch');
    await p.click('#chips .removeTag');
    await p.fill('#tags', 'de');
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Enter');
    assert.equal(await p.innerText('#chips button:first-child'), 'Dev');
    await p.fill('#tags', 'DEV');
    await p.keyboard.press('Enter');
    assert.equal(await p.locator('#chips > span').count(), 1);
    await p.click('#chips .removeTag');
    await p.fill('#tags', '项目 笔记');
    await p.keyboard.press('Enter');
    assert.equal(await p.locator('#chips > span').count(), 1);
    await p.keyboard.press('Backspace');
    assert.equal(await p.locator('#chips > span').count(), 0);
    await p.fill(
      '#edit',
      'Developer guide ' + 'a'.repeat(140) + '文字 前后 ' + 'b'.repeat(100) + '更多文字 <img> C++',
    );
    await p.click('#list b:text-is("First")');
    const firstRecord = () => p.evaluate(() => Object.values(ipc.notes).find(n => n.title === 'First'));
    const originalRecord = await firstRecord();
    await p.click('#edit');
    await p.keyboard.press('End');
    await p.keyboard.press('Space');
    assert.notDeepEqual(await firstRecord(), originalRecord);
    await p.keyboard.press('Backspace');
    assert.deepEqual(await firstRecord(), originalRecord);
    await p.fill('#search', '文字');
    assert.equal(await p.locator('.snippets mark').count(), 1);
    assert.equal(await p.locator('.snippets button').count(), 1);
    assert.equal(await p.innerText('.result span'), '2');
    assert.doesNotMatch(await p.innerText('.snippets'), /更多文字/);
    assert.match(await p.innerText('.snippets'), /前后/);
    assert.equal(await p.locator('.snippets img').count(), 0);
    await p.click('.toggleHits');
    assert(await p.isHidden('.snippets'));
    await p.click('.toggleHits');
    await p.fill('#search', 'C++');
    assert.equal(await p.innerText('.snippets mark'), 'C++');
    await p.fill('#search', 'iRs');
    assert.equal(await p.innerText('#list b mark'), 'irs');
    await p.fill('#search', '');
    for (const [query, expected] of [
      ['#dev #test', ['First']],
      ['#dev #other', []],
      ['#Dev 中文', ['First']],
      ['#dev Developer', []],
      ['first 中文 test', ['First']],
      ['Developer C++', ['Second']],
      ['"Developer guide"', ['Second']],
      ['"Developer C++"', []],
      ['title:irs', ['First']],
      ['title:Dev', []],
      ['title:First 中文', ['First']],
      ['IRs', ['First']],
      ['中文', ['First']],
      ['esT', ['First']],
      ['dev', ['First', 'Second']],
      ['#DE', []],
      ['#dEv', ['First']],
      ['#Developer', []],
      ['#Second', []],
      ['#', []],
      ['#eco', []],
      ['missing', []],
      ['', ['First', 'Second']],
    ]) {
      await p.fill('#search', query);
      assert.deepEqual((await p.locator('#list b').allTextContents()).sort(), expected);
    }
    const normalFirst = await p.locator('#list > div').filter({hasText:'First'}).first().innerHTML();
    await p.fill('#search', '#Dev');
    await p.click('#clearSearch');
    assert(await p.isHidden('#clearSearch'));
    assert(await p.evaluate(() => document.activeElement.id === 'search'));
    for (const order of ['title', 'titleDesc', 'createdAsc', 'createdDesc', 'modifiedAsc', 'modifiedDesc', 'recent']) {
      await p.selectOption('#listSort', order);
      assert.equal(await p.inputValue('#sortNotes'), order);
      const ascending = order === 'title' || order.endsWith('Asc');
      assert.deepEqual(await p.locator('#list b').allTextContents(), ascending ? ['First', 'Second'] : ['Second', 'First']);
    }
    await p.fill('#search', '中文');
    assert.equal(await p.locator('#list b').innerText(), 'First');
    await p.fill('#search', '');
    assert.equal(await p.locator('#filter').count(), 0);
    await p.fill('#search', '#');
    assert.equal(await p.locator('#searchTags button').count(), 2);
    await p.fill('#search','Developer guide');
    assert.deepEqual(await p.locator('.snippets mark').allTextContents(), ['Developer', 'guide']);
    await p.fill('#search', '#Dev #es');
    await p.click('#searchTags button');
    assert.equal(await p.inputValue('#search'), '#Dev #test');
    assert.equal(await p.innerHTML('#list > div'), normalFirst);
    assert.equal(await p.innerText('#list b'), 'First');
    assert.equal(await p.locator('#list mark').count(), 0);
    async function pickExportFolder() {
      assert(await p.isDisabled('#startExport'));
      await p.click('#chooseExportFolder');
      assert.equal(await p.innerText('#exportPath'),'/test/notes');
      assert.equal(await p.evaluate(()=>window.last.op),'exportFolder');
      assert(await p.isEnabled('#startExport'));
    }
    async function checkSearchExport(expected) {
      await p.evaluate(()=>window.openMarkdownExport());
      assert.equal(await p.inputValue('#exportScope'),'results');
      assert.equal(await p.textContent('#exportScope option:checked'),'Current search results ('+expected.length+')');
      if (expected.length) {
        await pickExportFolder();
        await p.click('#startExport');
        await p.waitForFunction(()=>document.querySelector('#exportReport').textContent.includes('Exported'));
        assert.deepEqual(await p.evaluate(()=>window.exportFiles),expected);
      } else assert(await p.isDisabled('#startExport'));
      await p.click('#cancelExport');
    }
    await checkSearchExport(['First.md']);
    await p.fill('#search','dev');
    await p.waitForFunction(()=>document.querySelectorAll('#list .result').length === 2);
    await checkSearchExport(['Second.md','First.md']);
    for (const format of ['html','pdf','md']) {
      await p.evaluate(()=>window.openMarkdownExport());
      await p.selectOption('#exportFormat',format);
      if (format !== 'md') {
        await pickExportFolder();
        await p.click('#startExport');
        await p.waitForFunction(()=>document.querySelector('#exportReport').textContent.includes('Exported'));
        assert.deepEqual(await p.evaluate(()=>window.exportFiles),['Second.'+format,'First.'+format]);
      }
      await p.click('#cancelExport');
    }
    await p.fill('#search','title:zzzzmissing');
    await p.waitForSelector('#list b',{state:'detached'});
    await checkSearchExport([]);
    await p.fill('#search','title:First');
    assert.equal(await p.innerText('#list b mark'),'First');
    await checkSearchExport(['First.md']);
    assert.equal(await p.locator('#list .snippets button').count(),0);
    await p.fill('#search', '#dE');
    assert.equal(await p.innerText('#searchTags span'), 'Dev');
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Enter');
    assert.equal(await p.inputValue('#search'), '#Dev');
    assert.equal(await p.innerText('#list b'), 'First');
    assert(await p.isHidden('#searchTags'));
    await p.fill('#search', '#es');
    await p.click('#searchTags button');
    assert.equal(await p.inputValue('#search'), '#test');
    await p.fill('#search', '#');
    await p.keyboard.press('Escape');
    assert(await p.isHidden('#searchTags'));
    assert.equal(await p.inputValue('#search'), '#');
    await p.fill('#search', '#test');
    assert.equal(await p.locator('#list b').innerText(), 'First');
    assert.doesNotMatch(await p.innerText('#list'), /#dev|#test/i);
    assert.equal(await p.innerHTML('#list > div'), normalFirst);
    assert.equal(await p.locator('#list small:visible').count(),2);
    assert.equal(await p.locator('#list :is(mark,.snippets,.toggleHits)').count(),0);
    await p.evaluate(() => receive({op:'search',data:{query:'test',matches:[]}}));
    assert.equal(await p.innerText('#list b'), 'First');
    await p.click('#list b');
    await p.click('#edit');
    assert(await p.isDisabled('#tableActions'));
    await p.click('#table');
    await p.keyboard.press('ArrowRight');
    assert.equal(await p.innerText('#tableSize'), '2 × 1');
    await p.keyboard.press('Escape');
    assert(await p.isHidden('#tablePicker'));
    await p.click('#table');
    const cell = p.locator('#tableGrid [data-col="3"][data-row="5"]');
    await cell.hover();
    assert.equal(await p.innerText('#tableSize'), '3 × 5');
    assert.equal(await p.locator('#tableGrid .chosen').count(), 15);
    await cell.click();
    assert.equal(await p.locator('#edit tr').count(), 5);
    assert.equal(await p.locator('#edit tr:first-child td').count(), 3);
    for (const k of ['flow', 'code']) {
      await p.click('#' + k);
      if (k === 'code') {
        await p.selectOption('#lang', 'rust');
        await p.fill('#source', 'fn main() {}');
      }
      await p.click('#ok');
    }
    assert.equal(await p.locator('td').count(), 15);
    assert(await p.locator('#edit .hljs-keyword').count());
    assert((await p.innerText('#edit')).includes('Publish'));
    await p.evaluate(() => window.createNote());
    await p.fill('#edit', 'Before');
    await p.keyboard.press('Enter');
    await p.click('#code');
    assert.equal(await p.inputValue('#lang'), 'auto');
    await p.fill('#source','def check():\n    return 42');
    await p.waitForSelector('#codePreview .hljs-keyword');
    assert.equal(await p.innerText('#codeDetection'),'Detected: python');
    assert.equal(await p.textContent('#codePreview .hljs-number'),'42');
    await p.selectOption('#lang','java');
    await p.fill('#source','public class Test {}');
    await p.click('#ok');
    await p.click('#edit pre .hljs-keyword');
    assert.equal(await p.locator('#contextTools').count(),0);
    await p.click('#code');
    assert.equal(await p.inputValue('#source'),'public class Test {}');
    assert.equal(await p.inputValue('#lang'),'java');
    assert.equal(await p.textContent('#codePreview'), 'public class Test {}\n');
    await p.selectOption('#lang','auto');
    await p.fill('#source','#include <iostream>\nint main() { return 0; }');
    await p.waitForFunction(()=>document.querySelector('#codeDetection').textContent==='Detected: cpp');
    assert.equal(await p.locator('#codePreview iostream').count(),0);
    const xml = '<configurations><conf name="test"/></configurations><dependencies><!-- test --><dependency/></dependencies>';
    await p.fill('#source',xml);
    await p.click('#formatCode');
    assert.match(await p.inputValue('#source'), /<configurations>\n  <conf/);
    assert.match(await p.inputValue('#source'), /<dependencies>\n  <!-- test -->/);
    assert(await p.locator('#codePreview .hljs-tag').count());
    await p.fill('#source','<bad><tag></bad>');
    await p.click('#formatCode');
    assert.equal(await p.inputValue('#source'),'<bad><tag></bad>');
    assert.match(await p.innerText('#codeDetection'), /Cannot format/);
    await p.fill('#source','const abc={id:1}');
    await p.keyboard.press('Alt+Shift+f');
    await p.waitForFunction(()=>document.querySelector('#source').value.includes('const abc = { id: 1 }'));
    assert.equal(await p.textContent('#lang option[value="plaintext"]'),'text');
    assert.equal(await p.locator('#lang option[value="php-template"]').count(),0);
    assert.equal(await p.locator('#lang option[value="php"]').count(),1);
    for (const [name,source,keyword] of [
      ['Dockerfile','# build\nFROM alpine:3.20\nRUN echo hi','FROM'],
      ['CMakeLists','cmake_minimum_required(VERSION 3.20)\nproject(Test)','cmake_minimum_required'],
    ]) {
      await p.fill('#source',source);
      await p.waitForFunction(name=>document.querySelector('#codeDetection').textContent==='Detected: '+name,name);
      assert.equal(await p.locator('#codePreview .hljs-keyword').first().innerText(),keyword);
    }
    await p.fill('#source','resource "aws_instance" "demo" {\n  count = 2 # servers\n  name = "web-${var.env}"\n}');
    await p.waitForFunction(()=>document.querySelector('#codeDetection').textContent==='Detected: terraform');
    assert.equal(await p.innerText('#codePreview .hljs-comment'),'# servers');
    assert.equal(await p.innerText('#codePreview .hljs-number'),'2');
    await p.selectOption('#lang','terraform');
    await p.click('#formatCode');
    assert.equal(await p.evaluate(()=>window.formatRequest.lang),'terraform');
    await p.evaluate(()=>receive({op:'formatCode',request:window.formatRequest.request,data:window.formatRequest.source}));
    await p.selectOption('#lang','auto');
    await p.fill('#source','object Demo{val x=1}');
    await p.waitForFunction(()=>document.querySelector('#codeDetection').textContent==='Detected: scala');
    assert(await p.locator('#codePreview .hljs-keyword').count());
    await p.selectOption('#lang','scala');
    await p.click('#formatCode');
    await p.fill('#source','object Changed {}');
    await p.evaluate(()=>receive({op:'formatCode',request:window.formatRequest.request,data:'object Demo { val x = 1 }'}));
    assert.equal(await p.inputValue('#source'),'object Changed {}');
    await p.selectOption('#lang','sql');
    await p.fill('#source','select a,b from demo where a=1');
    await p.click('#formatCode');
    assert.match(await p.inputValue('#source'),/SELECT[\s\S]*FROM/);
    await p.selectOption('#lang','json');
    await p.fill('#source','{"id":1}');
    await p.click('#formatCode');
    assert.match(await p.inputValue('#source'),/"id": 1/);
    await p.fill('#source','discard');
    await p.click('#cancel');
    await p.click('#edit pre');
    await p.click('#code');
    assert.equal(await p.inputValue('#source'),'public class Test {}');
    await p.selectOption('#lang','python');
    await p.fill('#source','def test():\n    return 1 < 2');
    await p.click('#ok');
    assert.equal(await p.locator('#edit pre').count(),1);
    assert.equal(await p.textContent('#edit pre code.language-python'),'def test():\n    return 1 < 2');
    assert.match(await p.innerText('#edit'),/Before/);
    await p.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable:true, value:{writeText: async text => { window.copiedCode = text; }}
    }));
    await p.hover('#title');
    assert(await p.isHidden('#copyCode'));
    await p.click('#edit pre code.language-python');
    await p.hover('#edit pre code.language-python');
    const beforeCopy = await p.innerHTML('#edit');
    await p.click('#copyCode');
    assert.equal(await p.evaluate(()=>window.copiedCode), 'def test():\n    return 1 < 2');
    assert.equal(await p.innerHTML('#edit'),beforeCopy);
    assert.equal(await p.getAttribute('#copyCode','title'),'Copied');
    await p.hover('#title');
    assert(await p.isHidden('#copyCode'));
    await p.evaluate(()=>delete navigator.clipboard);
    await p.keyboard.press('Meta+z');
    assert.equal(await p.textContent('#edit pre'),'public class Test {}');
    await p.evaluate(() => window.createNote());
    await p.evaluate(()=>window.openSettings());
    await p.click('#editorTab');
    assert.equal(await p.inputValue('#codeSize'),'14');
    await p.selectOption('#codeSize','18');
    assert.equal(await p.evaluate(()=>window.ipc.prefs.codeSize),'18');
    await p.check('#codeNumbers');
    await p.uncheck('#wrapCode');
    await p.uncheck('#showStats');
    await p.click('#prefClose');
    assert(await p.isHidden('#noteStats'));
    await p.evaluate(()=>document.getElementById('edit').innerHTML='<pre><code class="language-java">'+ 'int x;\n'.repeat(15) +'</code></pre>');
    await p.waitForSelector('#lineGutter span');
    assert.equal(await p.locator('#edit pre code').evaluate(el=>getComputedStyle(el).fontSize),'18px');
    assert.equal(await p.locator('#lineGutter span').first().evaluate(el=>getComputedStyle(el).lineHeight),
      await p.locator('#edit pre').evaluate(el=>getComputedStyle(el).lineHeight));
    assert.equal(await p.locator('#lineGutter span').first().innerText(),'1');
    assert.equal(await p.locator('#edit pre').evaluate(e=>getComputedStyle(e).whiteSpace),'pre');
    await p.hover('#edit pre');
    assert.equal(await p.inputValue('#codeLabel'),'java');
    const codeBox = await p.locator('#edit pre').boundingBox();
    const langBox = await p.locator('#codeLabel').boundingBox();
    const copyBox = await p.locator('#copyCode').boundingBox();
    assert(langBox.x > codeBox.x + codeBox.width / 2 && langBox.x < copyBox.x);
    assert(Math.abs(copyBox.x + copyBox.width - codeBox.x - codeBox.width) < 10);
    assert.equal(await p.locator('#edit pre').evaluate(el=>getComputedStyle(el).paddingTop),'12px');
    await p.hover('#title');
    assert(await p.isHidden('#codeTools'));
    assert.deepEqual(await p.locator('#edit pre').boundingBox(),codeBox);
    await p.hover('#edit pre');
    assert.equal(await p.locator('#codeFolds button').count(),0);
    const fullSource = await p.textContent('#edit pre');
    assert.equal(await p.locator('#codeLabel option[value="php-template"]').count(),0);
    for (const name of ['Dockerfile','CMakeLists']) {
      await p.selectOption('#codeLabel',{label:name});
      assert.equal(await p.textContent('#edit pre'),fullSource);
    }
    assert.equal(await p.textContent('#codeLabel option[value="plaintext"]'),'text');
    await p.click('#codeLabel');
    assert.equal(await p.evaluate(() => document.querySelector('#edit pre').dispatchEvent(
      new KeyboardEvent('keydown',{key:'Process',code:'KeyT',isComposing:true,bubbles:true,cancelable:true})
    )),false);
    await p.keyboard.type('ext',{delay:80});
    assert.equal(await p.inputValue('#codeLabel'),'plaintext');
    assert(await p.isHidden('#modal'));
    assert.equal(await p.textContent('#edit pre code.language-plaintext'),fullSource);
    await p.selectOption('#codeLabel','java');
    assert.equal(await p.textContent('#edit pre code.language-java'),fullSource);
    assert(await p.isVisible('#edit pre .hljs-type, #edit pre .hljs-keyword'));
    assert((await p.locator('#edit pre').boundingBox()).height > 180);
    await p.dblclick('#edit pre');
    for (const selector of ['#source','#codePreview'])
      assert.equal(await p.locator(selector).evaluate(el=>getComputedStyle(el).fontSize),'18px');
    await p.waitForSelector('#source');
    assert.equal(await p.inputValue('#lang'),'java');
    await p.click('#lang');
    await p.keyboard.type('TeXt');
    assert.equal(await p.inputValue('#lang'),'plaintext');
    await p.click('#lang');
    await p.keyboard.type('java');
    assert.equal(await p.locator('.languagePicker input').count(),0);
    assert.equal(await p.locator('#languageMatches').evaluate(el=>getComputedStyle(el).outlineStyle),'none');
    assert.equal(await p.locator('#languageMatches [role=option]').count(),await p.locator('#lang option').count());
    assert.equal(await p.innerText('#languageMatches [aria-selected=true]'),'java');
    await p.keyboard.press('ArrowDown');
    assert.equal(await p.innerText('#languageMatches [aria-selected=true]'),'javascript');
    await p.keyboard.press('Escape');
    assert.equal(await p.inputValue('#lang'),'plaintext');
    await p.click('#cancel');
    await p.evaluate(()=>window.openSettings());
    await p.click('#editorTab');
    assert.equal(await p.inputValue('#codeSize'),'18');
    assert.equal(await p.inputValue('#codeLimit'),'20');
    await p.fill('#codeLimit','5');
    await p.selectOption('#codeSize','14');
    await p.uncheck('#codeNumbers');
    await p.check('#wrapCode');
    await p.check('#showStats');
    await p.click('#prefClose');
    const fold = p.locator('#codeFolds button');
    await fold.waitFor();
    assert.equal(await fold.innerText(),'Show 10 more lines');
    assert.equal(await p.evaluate(()=>window.ipc.prefs.codeLimit),'5');
    await p.evaluate(() => Object.defineProperty(navigator,'clipboard',{
      configurable:true, value:{writeText: async text => { window.copiedCode = text; }}
    }));
    await p.hover('#edit pre');
    await p.click('#copyCode');
    assert.equal(await p.evaluate(()=>window.copiedCode),fullSource);
    await p.evaluate(()=>delete navigator.clipboard);
    const foldedHeight = (await p.locator('#edit pre').boundingBox()).height;
    await fold.click();
    await p.waitForSelector('#codeFolds [aria-expanded=true]');
    assert((await p.locator('#edit pre').boundingBox()).height > foldedHeight);
    await p.hover('#edit pre');
    const collapse = p.locator('#codeTools .codeCollapse');
    const copyRect = await p.locator('#copyCode').boundingBox();
    const collapseRect = await collapse.boundingBox();
    assert(copyRect.x + copyRect.width <= collapseRect.x);
    await p.hover('#title');
    assert(await collapse.isHidden());
    assert(await p.isHidden('#copyCode'));
    assert(await fold.isVisible());
    await p.hover('#edit pre');
    await collapse.click();
    await p.waitForSelector('#codeFolds [aria-expanded=false]');
    assert.equal(await collapse.getAttribute('aria-label'),'Expand code block');
    await collapse.click();
    await p.waitForSelector('.codeCollapse[aria-expanded=true]');
    await fold.click();
    await p.waitForSelector('#codeFolds [aria-expanded=false]');
    await p.dblclick('#edit pre');
    assert.equal(await p.inputValue('#source'),fullSource);
    await p.fill('#blockLimit','0');
    await p.click('#ok');
    await fold.waitFor({state:'detached'});
    assert.equal(await p.getAttribute('#edit pre','data-code-limit'),'0');
    await p.dblclick('#edit pre');
    await p.fill('#blockLimit','3');
    await p.click('#ok');
    await p.waitForSelector('#codeFolds button:text-is("Show 12 more lines")');
    assert.equal(await p.textContent('#edit pre'),fullSource);
    await p.evaluate(()=>window.openSettings());
    await p.fill('#codeLimit','20');
    await p.click('#prefClose');
    await p.fill('#edit','');
    await p.fill('#title','Block boundaries');
    await p.evaluate(() => {
      document.querySelector('#edit').innerHTML =
        '<p>Before</p>\n<pre><code>int main {\n}\n</code></pre>\n<p>Mac 下 gcc 编译 cpp 代码问题</p>\n<pre><code>gcc main.cpp\n</code></pre>';
    });
    const updatedCode = 'int main {\n  return 0;\n}\n';
    for (const language of ['plaintext', 'cpp']) {
      await p.locator('#edit pre').first().click();
      await p.click('#code');
      await p.selectOption('#lang', language);
      await p.fill('#source', updatedCode);
      await p.click('#ok');
      await p.click('#title');
      assert.equal(await p.locator('#edit pre').count(),2);
      assert.equal(await p.locator('#edit pre').first().textContent(),updatedCode);
      assert.equal(await p.locator('#edit pre + p').first().textContent(),'Mac 下 gcc 编译 cpp 代码问题');
    }
    await p.evaluate(() => window.createNote());
    await p.click('#list b:text-is("Block boundaries")');
    assert.equal(await p.textContent('#edit pre code.language-cpp'), updatedCode);
    await p.evaluate(() => window.createNote());
    await p.fill('#title','Auto language');
    await p.click('#edit');
    await p.click('#code');
    await p.fill('#source','fn main() {}');
    await p.click('#ok');
    assert.equal(await p.textContent('#edit code.language-rust'), 'fn main() {}');
    await p.evaluate(() => window.createNote());
    await p.fill('#title','Grid test');
    await p.click('#edit');
    await p.click('#table');
    await p.click('#tableGrid [data-col="3"][data-row="2"]');
    const cells = p.locator('#edit td');
    const openTableMenu = async (target = p.locator('#edit tr:first-child > :first-child').first()) => {
      await target.click({button:'right'});
      await p.waitForSelector('#tableTools');
    };
    const tableAction = async action => {
      await p.keyboard.press('Shift+F10');
      await p.click('#tableTools button[value='+action+']');
      assert(await p.isHidden('#tableTools'));
    };
    await cells.first().click();
    assert(await p.isHidden('#tableTools'));
    await p.click('#tableActions');
    assert(await p.isVisible('#tableTools'));
    await p.keyboard.press('Escape');
    await openTableMenu(cells.last());
    assert(await p.isDisabled('#tableTools button[value=right]'));
    await p.keyboard.press('Escape');
    assert(await p.isHidden('#tableTools'));
    await cells.first().click();
    await p.keyboard.type('Alpha');
    await p.keyboard.press('Tab');
    await p.keyboard.type('Beta');
    await p.keyboard.press('Shift+Tab');
    await p.click('#tableActions');
    assert(await p.isVisible('#tableTools'));
    assert(await p.isHidden('#tablePicker'));
    await p.click('#tableActions');
    assert(await p.isHidden('#tableTools'));
    await p.click('#tableActions');
    await p.click('#tableTools button[value=right]');
    assert(await p.isHidden('#tableTools'));
    assert.equal(await cells.count(),5);
    assert.match(await cells.first().innerText(),/Alpha[\s\S]*Beta/);
    await p.keyboard.press('Meta+z');
    assert.equal(await cells.count(),6);
    await p.keyboard.press('Meta+Shift+z');
    assert.equal(await cells.count(),5);
    await cells.first().click();
    await tableAction('split');
    assert.equal(await cells.count(),6);
    await tableAction('down');
    assert.equal(await cells.first().getAttribute('rowspan'),'2');
    await tableAction('below');
    assert.equal(await p.locator('#edit tr').count(),3);
    await tableAction('deleteRow');
    await tableAction('after');
    assert.equal(await cells.count(),7);
    await tableAction('deleteColumn');
    assert.equal(await cells.count(),5);
    await cells.first().click();
    await tableAction('split');
    await tableAction('header');
    assert.equal(await p.locator('#edit th').count(),3);
    await openTableMenu();
    await p.fill('#tableTools input[type=color]','#ff0000');
    assert.equal(await p.locator('#columnWidth').count(),0);
    const gridTable = p.locator('#edit table');
    await gridTable.evaluate(table => {
      const edit = document.getElementById('edit');
      const previous = edit.style.getPropertyValue('--editor-size');
      try {
        for (const size of ['16px', '20px']) {
          edit.style.setProperty('--editor-size', size);
          for (const el of [edit, table, ...table.querySelectorAll('td,th')]) {
            if (getComputedStyle(el).fontSize !== size) throw Error(el.tagName + ' text size mismatch');
          }
        }
      } finally {
        edit.style.setProperty('--editor-size', previous);
      }
    });
    const full = (await gridTable.boundingBox()).width;
    await openTableMenu();
    const slider = await p.locator('#tableWidth').boundingBox();
    await p.mouse.move(slider.x + slider.width / 2, slider.y + slider.height / 2);
    await p.mouse.down();
    await p.mouse.move(slider.x + slider.width * 0.6, slider.y + slider.height / 2, {steps:3});
    const previewWidth = (await gridTable.boundingBox()).width;
    assert(previewWidth < full && previewWidth > full * 0.5);
    await p.mouse.up();
    await openTableMenu();
    await p.fill('#tableWidth','100');
    await openTableMenu();
    await p.fill('#tableWidth','65');
    assert(Math.abs((await gridTable.boundingBox()).width - full * 0.65) < 2);
    await p.keyboard.press('Meta+z');
    assert(Math.abs((await gridTable.boundingBox()).width - full) < 2);
    await p.keyboard.press('Meta+Shift+z');
    assert(Math.abs((await gridTable.boundingBox()).width - full * 0.65) < 2);
    await cells.last().click();
    await p.keyboard.press('Tab');
    assert.equal(await p.locator('#edit tr').count(),3);
    await p.evaluate(() => window.createNote());
    await p.click('#list b:text-is("Grid test")');
    assert.equal(await p.locator('#edit th').first().evaluate(el=>el.style.backgroundColor),'rgb(255, 0, 0)');
    await cells.first().click();
    await openTableMenu();
    assert.equal(await p.inputValue('#tableWidth'), '65');
    await p.keyboard.press('Meta+Backslash');
    const wide = (await gridTable.boundingBox()).width;
    assert(Math.abs(wide - ((await p.locator('#edit').boundingBox()).width - 4) * 0.65) < 2);
    await p.keyboard.press('Meta+Backslash');
    await cells.first().click();
    await openTableMenu();
    await p.selectOption('#tableUnit','px');
    assert(Math.abs((await gridTable.boundingBox()).width - full * 0.65) < 2);
    await openTableMenu();
    await p.fill('#tableValue','2300');
    await p.press('#tableValue','Enter');
    assert.equal((await gridTable.boundingBox()).width,2300);
    await openTableMenu();
    await p.fill('#tableValue','480');
    await p.press('#tableValue','Enter');
    assert.equal((await gridTable.boundingBox()).width,480);
    await p.keyboard.press('Meta+Backslash');
    assert.equal((await gridTable.boundingBox()).width,480);
    await p.keyboard.press('Meta+Backslash');
    await p.evaluate(() => window.createNote());
    await p.click('#list b:text-is("Grid test")');
    await cells.first().click();
    await openTableMenu();
    assert.equal(await p.inputValue('#tableUnit'),'px');
    assert.equal(await p.inputValue('#tableWidth'),'480');
    async function dragOuter(dx, cancel = false) {
      const rect = await gridTable.boundingBox();
      const x = rect.x + rect.width - 2, y = rect.y + 12;
      await p.mouse.move(x,y);
      await p.mouse.down();
      assert.equal(await p.innerText('#tableResizeHint'), 'Table ' + Math.round(rect.width) + ' px');
      await p.mouse.move(x + dx,y,{steps:4});
      assert.equal(await p.innerText('#tableResizeHint'), 'Table ' + Math.round((await gridTable.boundingBox()).width) + ' px');
      assert(Math.abs((await gridTable.boundingBox()).width - rect.width - dx)<2);
      if (cancel) {
        await p.keyboard.press('Escape');
        assert(await p.isHidden('#tableResizeHint'));
      }
      await p.mouse.up();
      assert(await p.isHidden('#tableResizeHint'));
    }
    await p.keyboard.press('Escape');
    await dragOuter(-60, true);
    assert.equal((await gridTable.boundingBox()).width,480);
    await dragOuter(20);
    assert.equal((await gridTable.boundingBox()).width,500);
    await openTableMenu();
    await p.selectOption('#tableUnit','%');
    assert(Math.abs((await gridTable.boundingBox()).width - 500) < full / 100);
    await openTableMenu();
    await p.keyboard.press('Escape');
    const firstCol = p.locator('#edit th').first();
    const beforeDrag = await firstCol.boundingBox();
    const divider = beforeDrag.x + beforeDrag.width;
    const middle = beforeDrag.y + beforeDrag.height / 2;
    await p.mouse.move(divider - 2, middle);
    assert.equal(await firstCol.evaluate(el=>getComputedStyle(el).cursor),'col-resize');
    await p.mouse.down();
    await p.mouse.move(divider + 28, middle, {steps:5});
    assert(Math.abs((await firstCol.boundingBox()).width-beforeDrag.width-30)<2);
    const shown = await p.locator('#tableResizeHint').textContent();
    const measured = await p.locator('#edit th').evaluateAll(cells => cells.slice(0,2).map(c=>Math.round(c.getBoundingClientRect().width)));
    assert.deepEqual(shown.match(/\d+/g).map(Number),measured);
    await p.mouse.up();
    assert(await p.isHidden('#tableResizeHint'));
    await p.keyboard.press('Meta+z');
    assert(Math.abs((await firstCol.boundingBox()).width-beforeDrag.width)<2);
    await p.keyboard.press('Meta+Shift+z');
    await p.evaluate(() => window.createNote());
    await p.click('#list b:text-is("Grid test")');
    assert(Math.abs((await firstCol.boundingBox()).width-beforeDrag.width-30)<2);
    await firstCol.click();
    await tableAction('after');
    assert((await p.locator('#edit th').nth(1).boundingBox()).width > 80);
    await firstCol.click();
    const startWidth = (await gridTable.boundingBox()).width;
    const ratio = (await firstCol.boundingBox()).width / startWidth;
    await dragOuter(-70);
    assert(await gridTable.evaluate(el=>el.style.width.endsWith('%')));
    assert(Math.abs((await firstCol.boundingBox()).width - ratio*(startWidth-70))<2);
    await p.keyboard.press('Meta+z');
    assert(Math.abs((await gridTable.boundingBox()).width-startWidth)<2);
    await p.keyboard.press('Meta+Shift+z');
    await p.evaluate(() => window.createNote());
    await p.click('#list b:text-is("Grid test")');
    assert(Math.abs((await gridTable.boundingBox()).width-startWidth+70)<2);
    await firstCol.click();
    await openTableMenu();
    await p.click('#tableTools button[value=deleteTable]');
    await p.click('#ok');
    assert.equal(await p.locator('#edit table').count(),0);
    await p.evaluate(() => window.createNote());
    await p.fill('#title', 'Wiki');
    await p.click('#edit');
    await p.keyboard.type('# Hello **bold**');
    assert.equal(await p.innerText('#edit'), '# Hello **bold**');
    await p.keyboard.press('Enter');
    await p.keyboard.type('/info');
    await p.keyboard.press('Enter');
    await p.fill('#blockText', 'Important');
    await p.click('#ok');
    assert.equal(await p.innerText('#edit .panel'), 'Important');
    await p.click('#plus');
    assert(await p.evaluate(() => getComputedStyle(document.getElementById('findBlock')).backgroundColor ===
      getComputedStyle(document.getElementById('bar')).backgroundColor));
    assert.equal(await p.locator('#choices button:has-text("Action item")').count(), 0);
    await p.click('#choices button:has-text("Checkbox")');
    await p.keyboard.type('Review');
    await p.check('#edit input');
    await p.click('#plus');
    await p.click('#choices button:has-text("Link to note")');
    await p.click('#ok');
    await p.click('#edit a');
    assert.notEqual(await p.inputValue('#title'), 'Wiki');
    await p.click('#list b:text-is("Wiki")');
    assert(await p.isChecked('#edit input'));
    assert.equal(await p.innerText('#edit .panel'), 'Important');
    for (const selector of ['#edit', '#title', '#bar', '#search', '#list', 'body']) {
      assert(
        await p
          .locator(selector)
          .evaluate(
            (el) =>
              !el.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true, bubbles: true })),
          ),
      );
    }
    await p.evaluate(() => window.createNote());
    await p.click('#edit');
    await p.evaluate(() => {
      const el = document.getElementById('edit');
      el.innerHTML = '<p>Demo</p><p>Target</p>';
      getSelection().selectAllChildren(el.firstChild);
    });
    const tool = async label => {
      await p.click('#textTools');
      await p.click('#stylePanel [aria-label="' + label + '"]');
    };
    await tool('Center');
    assert.equal(await p.locator('#edit p').first().evaluate(el => getComputedStyle(el).textAlign),'center');
    await tool('Align left');
    await p.click('#textInk');
    await p.click('#stylePanel [aria-label="#b42330"]');
    await p.click('#backInk');
    await p.click('#stylePanel [aria-label="#fff1ad"]');
    assert.equal(await p.evaluate(() => getSelection().toString()),'Demo');
    assert.deepEqual(await p.evaluate(() => window.ipc.prefs.recentColors),{color:['#b42330'],highlightColor:['#fff1ad']});
    await p.click('#backInk');
    await p.click('#stylePanel [aria-label="Clear background"]');
    await p.click('#textInk');
    assert.equal(await p.locator('#stylePanel .colorGrid').last().locator('button').first().getAttribute('aria-label'),'#b42330');
    await p.click('#stylePanel [aria-label="Default text color"]');
    await p.click('#inlineCode');
    assert.equal(await p.innerText('#edit code'),'Demo');
    await p.click('#edit code');
    await p.click('#inlineCode');
    assert.equal(await p.locator('#edit code').count(),0);
    await p.evaluate(() => {
      const el = document.getElementById('edit');
      el.innerHTML = '<p><b style="font-size:22px;color:red">Sample</b></p><p>Target</p>';
      getSelection().selectAllChildren(el.querySelector('b'));
    });
    await tool('Format painter');
    await p.evaluate(() => {
      const el = document.getElementById('edit');
      getSelection().selectAllChildren(el.lastChild);
      el.dispatchEvent(new PointerEvent('pointerup'));
    });
    assert.equal(await p.locator('#edit p:last-child b').evaluate(el => getComputedStyle(el).fontSize),'22px');
    await tool('Clear formatting');
    assert.equal(await p.locator('#edit p:last-child b').count(),0);
    await p.evaluate(() => window.createNote());
    await p.click('#edit');
    await p.keyboard.type('Run `a < b && c` now');
    assert.equal(await p.innerText('#edit code'), 'a < b && c');
    assert.equal((await p.innerText('#edit')).replaceAll('\u00a0',' ').replaceAll('\u200b',''), 'Run a < b && c now');
    assert.equal(await p.evaluate(() => getSelection().anchorNode.parentElement.closest('code') === null), true);
    await p.keyboard.type(' `next`');
    assert.equal(await p.locator('#edit code').count(), 2);
    await p.evaluate(() => document.execCommand('undo'));
    assert((await p.innerText('#edit')).includes('`next`'));
    await p.evaluate(() => window.createNote());
    await p.click('#edit');
    await p.keyboard.type('``` js');
    await p.keyboard.press('Shift+Enter');
    await p.keyboard.type('  const s = `hello`;');
    assert.equal(await p.locator('#edit code').count(), 0);
    await p.keyboard.press('Shift+Enter');
    await p.keyboard.type('```');
    await p.keyboard.press('Enter');
    await p.waitForSelector('#edit pre .hljs-keyword');
    assert.equal(await p.textContent('#edit pre'), '  const s = `hello`;');
    await p.keyboard.type('After');
    assert.equal(await p.textContent('#edit pre'), '  const s = `hello`;');
    assert((await p.innerText('#edit')).endsWith('After'));
    await p.evaluate(() => {
      const edit = document.querySelector('#edit');
      edit.innerHTML = '<p>Before</p><p><span>```python</span><br>print(42)<br>```</p><p>After</p>';
      getSelection().collapse(edit.children[1].lastChild, 3);
    });
    await p.click('#title');
    assert.equal(await p.textContent('#edit pre'), 'print(42)');
    assert.deepEqual(await p.locator('#edit p').allTextContents(), ['Before', 'After']);
    await p.evaluate(() => window.createNote());
    await p.click('#edit');
    await p.keyboard.type('```java');
    await p.keyboard.press('Enter');
    await p.keyboard.type('import abc');
    await p.keyboard.press('Enter');
    await p.keyboard.type('```');
    assert.equal(await p.locator('#edit pre').count(), 0);
    await p.keyboard.press('Enter');
    await p.waitForSelector('#edit pre .hljs-keyword');
    assert.equal(await p.innerText('#edit pre'), 'import abc');
    await p.click('#edit pre');
    await p.evaluate(() => getSelection().selectAllChildren(document.querySelector('#edit code')));
    const liveText = (name) =>
      p.evaluate(
        (name) =>
          Array.from(CSS.highlights.get('live-' + name) || [], (r) => r.toString()).join(''),
        name,
      );
    await p.keyboard.insertText('public class Test {}');
    assert.equal(await liveText('keyword'), 'publicclass');
    await p.keyboard.press('Meta+z');
    assert.equal(await p.innerText('#edit pre'), 'import abc');
    await p.keyboard.press('Meta+Shift+z');
    assert.equal(await liveText('keyword'), 'publicclass');
    await p.click('#title');
    assert.equal(await p.innerText('#edit pre'), 'public class Test {}');
    assert.equal(await p.locator('#edit pre .hljs-keyword').first().innerText(), 'public');
    await p.fill('#title', 'Java test');
    await p.click('#edit pre');
    await p.evaluate(() => {
      const s = getSelection();
      s.selectAllChildren(document.querySelector('#edit code'));
      s.collapseToEnd();
    });
    await p.keyboard.press('Enter');
    await p.keyboard.type('// line two');
    assert.equal(await liveText('comment'), '// line two');
    assert.equal(
      await p.evaluate(() =>
        document.querySelector('#edit pre').contains(getSelection().anchorNode),
      ),
      true,
    );
    await p.click('#code');
    assert.equal(await p.inputValue('#source'), 'public class Test {}\n// line two');
    assert.equal(await p.inputValue('#lang'), 'java');
    await p.click('#cancel');
    await p.click('#edit pre');
    await p.keyboard.press('Escape');
    await p.waitForSelector('#edit pre .hljs-comment');
    await p.evaluate(() => window.createNote());
    await p.click('#edit');
    await p.keyboard.type('```python');
    await p.keyboard.press('Enter');
    await p.keyboard.type('print(42)');
    await p.click('#title');
    assert.equal(await p.locator('#edit pre').count(), 0);
    await p.click('#list b:text-is("Java test")');
    assert.equal((await p.innerText('#edit pre')).trim(), 'public class Test {}\n// line two');
    await p.evaluate(() => window.createNote());
    await p.fill('#edit', 'abc');
    for (const style of ['h1', 'h2', 'h3', 'p', 'h1', 'p']) {
      await p.selectOption('#heading', style);
      assert.equal(await p.inputValue('#heading'), style);
      assert.equal(await p.innerText('#edit ' + style), 'abc');
      const px = {h1: 28, h2: 24, h3: 20, p: 16}[style];
      assert.equal(await p.locator('#edit ' + style).evaluate(el => getComputedStyle(el).fontSize), px + 'px');
      assert.equal(await p.inputValue('#size'), String(px));
    }
    await p.fill('#edit', 'First');
    await p.selectOption('#heading', 'h2');
    await p.keyboard.press('End');
    await p.keyboard.press('Enter');
    await p.keyboard.type('Second');
    await p.waitForFunction(() => document.querySelector('#heading').value === 'p');
    await p.click('#edit h2');
    await p.waitForFunction(() => document.querySelector('#heading').value === 'h2');
    await p.selectOption('#heading', 'p');
    assert.equal(await p.locator('#edit h2').count(), 0);
    await p.evaluate(() => window.createNote());
    await p.fill('#edit', 'Item');
    for (const type of ['ul', 'ol', 'ul', '']) {
      await p.selectOption('#listStyle', type);
      assert.equal(await p.inputValue('#listStyle'), type);
      assert.equal(await p.locator('#edit li').count(), type ? 1 : 0);
      if (type) assert.equal(await p.innerText('#edit ' + type + ' li'), 'Item');
    }
    for (const kind of ['ul','ol']) {
      await p.fill('#edit','Parent');
      await p.selectOption('#listStyle',kind);
      await p.keyboard.press('End');
      await p.keyboard.press('Enter');
      await p.keyboard.type('Child');
      await p.keyboard.press('Tab');
      assert.equal(await p.innerText(`#edit ${kind} ${kind} li`),'Child');
      await p.keyboard.press('Enter');
      await p.keyboard.type('Leaf');
      await p.selectOption('#listStyle','indent');
      assert.equal(await p.innerText(`#edit ${kind} ${kind} ${kind} li`),'Leaf');
      await p.keyboard.press('Shift+Tab');
      assert.equal(await p.locator(`#edit ${kind} ${kind} ${kind}`).count(),0);
      await p.selectOption('#listStyle','outdent');
      assert.equal(await p.innerText(`#edit > ${kind} > li:last-child`),'Leaf');
    }
    await p.fill('#title','Nested list test');
    await p.evaluate(() => window.createNote());
    assert(await p.locator('#title').evaluate(el => el === document.activeElement));
    const mod = process.env.NEVERNOTE_WINDOWS_UI ? 'Control' : 'Meta';
    await p.fill('#title','Long title '.repeat(25));
    assert((await p.locator('#title').boundingBox()).height > 31);
    await p.evaluate(()=>document.getElementById('title').setSelectionRange(0,0));
    await p.keyboard.press('ArrowDown');
    assert(await p.locator('#title').evaluate(el=>el === document.activeElement && el.selectionStart > 0));
    await p.keyboard.press(mod+'+a');
    await p.keyboard.type('Short');
    assert.equal(await p.inputValue('#title'),'Short');
    assert.equal((await p.locator('#title').boundingBox()).height,31);
    await p.keyboard.press('ArrowDown');
    await p.keyboard.type('First');
    await p.keyboard.press('Enter');
    await p.keyboard.type('Second');
    await p.keyboard.press('ArrowUp');
    assert(await p.locator('#edit').evaluate(el=>el === document.activeElement));
    await p.keyboard.press('ArrowUp');
    assert(await p.locator('#title').evaluate(el=>el === document.activeElement && el.selectionStart === 5));
    for (const key of ['Enter','Tab']) {
      await p.keyboard.press(key);
      assert(await p.locator('#edit').evaluate(el=>el === document.activeElement && getSelection().anchorOffset === 0));
      await p.keyboard.press('ArrowUp');
    }
    await p.keyboard.press('Escape');
    assert(await p.locator('#title').evaluate(el=>el !== document.activeElement));
    for (const [html,selector] of [['<p>Body</p>','p'],['<ul><li>Body</li></ul>','ul > li']]) {
      await p.evaluate(html=>document.getElementById('edit').innerHTML=html,html);
      await p.click('#title');
      await p.keyboard.press('Enter');
      await p.keyboard.type('Start ');
      assert.equal(await p.innerText('#edit > '+selector),'Start Body');
    }
    await p.click('#list b:text-is("Nested list test")');
    assert.equal(await p.innerText('#edit ol ol li'),'Child');
    await p.click('#edit ol ol li');
    const checkFormats = async expected => {
      await p.waitForFunction(values => [...document.querySelectorAll('#bar [data-c]')]
        .every((btn,i) => btn.getAttribute('aria-pressed') === String(values[i])), expected);
    };
    await p.evaluate(() => {
      const edit = document.querySelector('#edit');
      edit.innerHTML = '<p><strong>Bold<u><s><em>All</em></s></u></strong>Plain</p>';
      getSelection().selectAllChildren(edit.querySelector('strong'));
    });
    await checkFormats([true,false,false,false]);
    await p.evaluate(() => getSelection().selectAllChildren(document.querySelector('#edit em')));
    await checkFormats([true,true,true,true]);
    await p.evaluate(() => getSelection().selectAllChildren(document.querySelector('#edit p')));
    await checkFormats([false,false,false,false]);
    await p.evaluate(() => getSelection().collapse(document.querySelector('#edit em').firstChild,1));
    await checkFormats([true,true,true,true]);
    await p.click('#bar [data-c="bold"]');
    await checkFormats([false,true,true,true]);
    await p.evaluate(() => {
      const edit = document.querySelector('#edit');
      edit.focus();
      edit.innerHTML = '<p>Shortcut</p>';
      getSelection().selectAllChildren(edit.firstChild);
    });
    await checkFormats([false,false,false,false]);
    const quick = p.locator('#selectionTools');
    await quick.waitFor();
    assert.equal(await quick.locator('[data-tool=bold]').getAttribute('aria-pressed'),'false');
    await quick.locator('[data-tool=italic]').click();
    await checkFormats([false,true,false,false]);
    await quick.locator('[data-tool=italic]').click();
    await checkFormats([false,false,false,false]);
    await quick.locator('[data-tool=textInk]').click();
    assert(await p.isVisible('#stylePanel'));
    await p.keyboard.press('Escape');
    await quick.waitFor({state:'hidden'});
    const wideView = p.viewportSize();
    await p.setViewportSize({width:560,height:600});
    await p.waitForSelector('#moreTools');
    assert(await p.isHidden('#bar [data-c="bold"]'));
    assert(await p.locator('#bar').evaluate(el => el.scrollWidth <= el.clientWidth && el.offsetHeight === 36));
    await p.click('#moreTools');
    await p.click('#extraTools [data-c="bold"]');
    await checkFormats([true,false,false,false]);
    assert.equal(await p.evaluate(() => getSelection().toString()), 'Shortcut');
    assert(await p.isHidden('#extraTools'));
    await p.click('#moreTools');
    await p.click('#extraTools [data-c="bold"]');
    await checkFormats([false,false,false,false]);
    await p.click('#moreTools');
    await p.keyboard.press('Escape');
    assert(await p.isHidden('#extraTools'));
    await p.setViewportSize(wideView);
    await p.waitForSelector('#moreTools',{state:'hidden'});
    assert(await p.isVisible('#flow'));
    for (const [key, states] of [['b',[true,false,false]], ['i',[true,true,false]],
      ['u',[true,true,true]], ['b',[false,true,true]], ['i',[false,false,true]], ['u',[false,false,false]]]) {
      await p.keyboard.press(mod + '+' + key);
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#bar [data-c]')].map(b => b.getAttribute('aria-pressed') === 'true')), [...states,false], key + ' ' + await p.innerHTML('#edit'));
      assert.equal(await p.evaluate(() => getSelection().toString()), 'Shortcut');
    }
    await p.keyboard.press(mod + '+Shift+x');
    await checkFormats([false,false,false,true]);
    await p.click('#bar [data-c="strikeThrough"]');
    await checkFormats([false,false,false,false]);
    assert.equal(await p.evaluate(() => getSelection().toString()), 'Shortcut');
    await p.click('#bar [data-c="strikeThrough"]');
    await checkFormats([false,false,false,true]);
    await p.keyboard.press(mod + '+Shift+x');
    await checkFormats([false,false,false,false]);
    await p.keyboard.press(mod + '+Alt+2');
    assert.equal(await p.innerText('#edit h2'), 'Shortcut');
    await p.keyboard.press(mod + '+Alt+0');
    assert.equal(await p.innerText('#edit p'), 'Shortcut');
    for (const [key, tag] of [['7','ol'], ['8','ul']]) {
      await p.keyboard.press(mod + '+Shift+' + key);
      assert.equal(await p.innerText('#edit ' + tag + ' li'), 'Shortcut');
      await p.keyboard.press(mod + '+Shift+' + key);
    }
    await p.evaluate(() => {
      const el = document.querySelector('#edit');
      el.innerHTML = '<p>See <b>Example</b> here</p>';
      getSelection().selectAllChildren(el.querySelector('b'));
    });
    await p.keyboard.press(mod + '+k');
    assert.equal(await p.inputValue('#linkText'), 'Example');
    await p.fill('#linkUrl','javascript:alert(1)');
    await p.click('#linkApply');
    assert(await p.isVisible('#linkDialog'));
    await p.fill('#linkUrl','example.com/docs');
    await p.keyboard.press('Enter');
    assert.equal(await p.getAttribute('#edit a','href'),'https://example.com/docs');
    const insideLink = async () => {
      await p.evaluate(() => {
        const a = document.querySelector('#edit a');
        getSelection().collapse(document.createTreeWalker(a, NodeFilter.SHOW_TEXT).nextNode(), 2);
      });
      await p.waitForSelector('#webLink[aria-pressed=true]');
    };
    await insideLink();
    await p.click('#webLink');
    assert.equal(await p.inputValue('#linkUrl'),'https://example.com/docs');
    await p.fill('#linkUrl','https://example.org/new');
    await p.click('#linkApply');
    assert.equal(await p.getAttribute('#edit a','href'),'https://example.org/new');
    assert.equal(await p.innerText('#edit b'), 'Example');
    await insideLink();
    await p.keyboard.press(mod + '+k');
    await p.fill('#linkText','New text');
    await p.click('#linkApply');
    assert.equal(await p.innerText('#edit a'),'New text');
    await insideLink();
    await p.keyboard.press(mod + '+k');
    await p.click('#unlink');
    assert.equal(await p.locator('#edit a').count(),0);
    assert.equal((await p.innerText('#edit')).replaceAll('\u00a0',' '),'See New text here');
    const winMenu = !!process.env.NEVERNOTE_WINDOWS_UI;
    async function command(menu, key) {
      if (winMenu) {
        await p.focus('#win' + menu);
        await p.selectOption('#win' + menu, key);
      } else await p.evaluate(k => editorCommand(k), key);
    }
    await p.click('#title');
    await p.waitForFunction(() => window.nevernoteWindows ? document.getElementById('winFormat').disabled : !window.menuState.editing);
    await p.evaluate(() => {
      const edit = document.getElementById('edit');
      edit.focus();
      edit.innerHTML = '<p>Menu text</p>';
      const text = edit.firstChild.firstChild;
      getSelection().setBaseAndExtent(text, 0, text, 4);
    });
    await p.waitForFunction(() => window.nevernoteWindows ? !document.getElementById('winFormat').disabled : window.menuState.editing);
    await command('Format','bold');
    await checkFormats([true,false,false,false]);
    await p.waitForFunction(() => window.nevernoteWindows ? document.querySelector('#winFormat option[value=bold]').text.startsWith('✓') : window.menuState.checked.includes('bold'));
    await command('Format','size24');
    assert.equal(await p.inputValue('#size'),'24');
    assert.equal(await p.evaluate(() => getSelection().toString()),'Menu');
    await command('Format','clear');
    await checkFormats([false,false,false,false]);
    await command('View','toolbar');
    await p.waitForSelector('#bar',{state:'hidden'});
    await command('Insert','table');
    await p.waitForSelector('#rows');
    await p.click('#cancel');
    await p.focus('#edit');
    await command('View','toolbar');
    await p.waitForSelector('#bar:not([hidden])');
    await command('View','sidebar');
    await p.waitForSelector('#sidebar',{state:'hidden'});
    await command('View','search');
    await p.waitForSelector('#sidebar',{state:'visible'});
    assert(await p.evaluate(() => document.activeElement.id === 'search'));
    const railWidth = () => p.locator('#sidebarFrame').evaluate(el => el.offsetWidth);
    const finishRail = () => p.locator('#sidebarFrame').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    const dragRail = async x => {
      await p.mouse.move(await railWidth(), 150);
      await p.mouse.down();
      await p.mouse.move(x, 150, {steps:8});
      await p.mouse.up();
      await finishRail();
    };
    await finishRail();
    await dragRail(375);
    assert.equal(await railWidth(),375);
    await dragRail(130);
    assert.equal(await railWidth(),0);
    assert.deepEqual(await p.evaluate(()=>window.ipc.prefs.sidebar),{collapsed:true,width:375});
    await p.mouse.move(2,150);
    await p.click('#sidebarArrow');
    await finishRail();
    assert.equal(await railWidth(),375);
    await p.mouse.dblclick(375,150);
    await finishRail();
    assert.equal(await railWidth(),0);
    await p.evaluate(()=>receive({op:'preferences',data:{...window.ipc.prefs,sidebar:{collapsed:false,width:300}}}));
    await finishRail();
    assert.equal(await railWidth(),300);
    await command('Help','documentation');
    await p.waitForSelector('#documentation');
    await p.click('#guideTabs button:has-text("Search and tags")');
    assert(await p.isVisible('#documentation code:has-text("#Java #Spring")'));
    assert(await p.isHidden('#guidePanel0'));
    await p.keyboard.press('ArrowDown');
    assert(await p.isVisible('#guidePanel2'));
    assert.equal(await p.locator('#guideContent section:visible').count(), 1);
    await p.click('#guideClose');
    assert(await p.isHidden('#documentation'));
    await p.fill('#edit', 'Small Large');
    await p.evaluate(() => {
      const n = document
        .createTreeWalker(document.querySelector('#edit'), NodeFilter.SHOW_TEXT)
        .nextNode();
      getSelection().setBaseAndExtent(n, 6, n, 11);
    });
    await p.waitForTimeout(50);
    for (const px of ['24', '19']) {
      await p.selectOption('#size', px);
      assert.equal(await p.innerText('#edit'), 'Small Large');
      assert.equal(await p.evaluate(() => getSelection().toString()), 'Large');
      assert.equal(
        await p
          .locator('#edit font')
          .last()
          .evaluate((el) => getComputedStyle(el).fontSize),
        px + 'px',
      );
    }
    for (const [id, color] of [
      ['color', '#ab1234'],
      ['highlightColor', '#ffe890'],
    ]) {
      await p.locator('#' + id).evaluate((el, v) => {
        el.value = v;
        el.dispatchEvent(new Event('change'));
      }, color);
    }
    const styles = await p.evaluate(() => {
      const text = document.createTreeWalker(document.querySelector('#edit'), NodeFilter.SHOW_TEXT);
      while (text.nextNode()) {
        if (text.currentNode.data === 'Large') {
          getSelection().collapse(text.currentNode, 2);
          let el = text.currentNode.parentElement;
          const fg = getComputedStyle(el).color;
          while (el && getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)')
            el = el.parentElement;
          return [fg, el && getComputedStyle(el).backgroundColor];
        }
      }
    });
    assert.deepEqual(styles, ['rgb(171, 18, 52)', 'rgb(255, 232, 144)']);
    await p.waitForFunction(() => document.querySelector('#size').value === '19');
    await p.evaluate(() =>
      getSelection().collapse(
        document.createTreeWalker(document.querySelector('#edit'), NodeFilter.SHOW_TEXT).nextNode(),
        2,
      ),
    );
    await p.waitForFunction(() => document.querySelector('#size').value === '16');
    await p.selectOption('#size', '22');
    await p.keyboard.type('abc');
    assert.equal(
      await p.evaluate(() => getComputedStyle(getSelection().anchorNode.parentElement).fontSize),
      '22px',
    );
    await p.evaluate(() => {
      const edit = document.querySelector('#edit');
      edit.innerHTML = '<p>Left <strong style="font-size:24px">Big</strong> Small Right</p>';
      const bold = edit.querySelector('strong');
      getSelection().setBaseAndExtent(bold.firstChild, 0, bold.nextSibling, 6);
    });
    await p.waitForFunction(() => document.querySelector('#size').selectedIndex === -1);
    await p.focus('#size');
    await p.selectOption('#size', '17');
    assert.equal(await p.evaluate(() => getSelection().toString()), 'Big Small');
    assert.equal(await p.locator('#edit strong').evaluate(el => getComputedStyle(el.firstChild.parentElement).fontSize), '17px');
    await p.selectOption('#size', '28');
    assert.deepEqual(await p.evaluate(() => {
      const nodes = document.createTreeWalker(document.querySelector('#edit'), NodeFilter.SHOW_TEXT);
      const sizes = [];
      while (nodes.nextNode()) sizes.push(...Array(nodes.currentNode.length).fill(getComputedStyle(nodes.currentNode.parentElement).fontSize));
      return [...new Set(sizes.slice(0,5)), ...new Set(sizes.slice(5,14)), ...new Set(sizes.slice(14))];
    }), ['16px','28px','16px']);
    assert.equal(await p.locator('#preferencesButton, #sidebarToggle').count(), 0);
    await p.keyboard.press('Meta+,');
    await p.waitForSelector('#preferences');
    await p.click('#appearanceTab');
    const themeColors = new Set();
    const papers = {indigo:'rgb(251, 251, 255)', ocean:'rgb(245, 251, 255)', paper:'rgb(255, 250, 240)',
      rose:'rgb(255, 247, 250)', graphite:'rgb(250, 250, 250)', frost:'rgb(251, 252, 255)'};
    await p.evaluate(() => {
      document.getElementById('edit').insertAdjacentHTML('beforeend',
        '<div id="themeCheck"><pre>let x</pre><table><tr><th>Header</th><td style="background-color:#123456;color:#abcdef">Text</td></tr></table></div>');
    });
    const contentBeforeTheme = await p.innerHTML('#edit');
    for (const theme of ['ocean','paper','rose','graphite','frost','indigo']) {
      await p.click('#theme label[data-theme=' + theme + ']');
      assert.equal(await p.evaluate(()=>window.ipc.prefs.theme), theme);
      assert.equal(await p.getAttribute('html','data-theme'), theme);
      const palette = await p.evaluate(async () => {
        const css = sel => getComputedStyle(document.querySelector(sel));
        const pane = document.getElementById('notePane');
        const transitions = pane.getAnimations().filter(a => a.transitionProperty === 'background-color');
        await Promise.all(transitions.map(a => a.finished));
        const bg = sel => css(sel).backgroundColor;
        return [transitions[0]?.effect.getTiming().duration, bg('#notePane'),bg('#tagRow'),
          bg('#bar'),bg('#sidebar'),bg('#themeCheck td'),css('#themeCheck td').color,
          bg('#themeCheck pre'),bg('#themeCheck th')];
      });
      const rail = palette[4].match(/\d+/g).map(channel => Number(channel) / 255);
      const barColor = palette[3].match(/[\d.]+/g).map(Number);
      assert(barColor.length === 4 && [...rail, 0.85].every((v,i) => Math.abs(v - barColor[i]) < 0.001));
      assert.deepEqual(palette.slice(0,3), [200,papers[theme],papers[theme]]);
      assert.deepEqual(palette.slice(5,7), [
        'rgb(18, 52, 86)','rgb(171, 205, 239)']);
      assert.notEqual(palette[7],papers[theme]);
      assert.notEqual(palette[8],papers[theme]);
      assert.deepEqual(await p.evaluate(() => {
        const pane = getComputedStyle(document.getElementById('notePane'));
        return [pane.borderTopLeftRadius, pane.borderTopRightRadius,
          pane.borderBottomLeftRadius, pane.borderBottomRightRadius, getComputedStyle(document.body).backgroundColor];
      }), ['14px','14px','0px','0px',palette[4]]);
      themeColors.add(await p.locator('#sidebar').evaluate(el=>getComputedStyle(el).backgroundColor));
      assert.equal(await p.innerHTML('#edit'),contentBeforeTheme);
      assert(await p.locator('#theme').evaluate(el=>el.scrollWidth <= el.clientWidth));
    }
    assert.equal(themeColors.size,6);
    await p.click('#theme label[data-theme=dark]');
    assert.equal(await p.getAttribute('html','data-theme'),'dark');
    await p.emulateMedia({colorScheme:'light'});
    await p.click('#theme label[data-theme=system]');
    assert.equal(await p.getAttribute('html','data-theme'),'frost');
    await p.emulateMedia({colorScheme:'dark'});
    await p.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
    await p.emulateMedia({colorScheme:'light'});
    await p.click('#theme label[data-theme=indigo]');
    await p.evaluate(() => document.getElementById('themeCheck').remove());
    await p.evaluate(()=>receive({op:'preferences',data:{...window.ipc.prefs,theme:'ocean'}}));
    assert(await p.isChecked('#theme input[value=ocean]'));
    await p.locator('#appearanceTab').focus();
    await p.keyboard.press('ArrowDown');
    assert(await p.isVisible('#listPanel'));
    await p.keyboard.press('ArrowDown');
    assert(await p.isVisible('#editorPanel'));
    assert.equal(await p.locator('#preferences [role=tabpanel]:visible').count(),1);
    const normalViewport = p.viewportSize();
    await p.setViewportSize({width:620,height:480});
    const closePosition = await p.locator('#prefClose').boundingBox();
    for (const category of ['appearance','list','import','sync','editor']) {
      await p.click('#' + category + 'Tab');
      await p.locator('#prefContent').evaluate(el => el.scrollTop = el.scrollHeight);
      assert.deepEqual(await p.locator('#prefClose').boundingBox(), closePosition);
      assert(await p.locator('#prefContent').evaluate(el => el.scrollWidth <= el.clientWidth));
      assert(await p.locator('#prefRail').evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    assert.equal(await p.locator('#preferences #checkUpdate,#updatesTab,#updatesPanel').count(),0);
    await p.click('#prefClose');
    await p.evaluate(()=>window.openAbout());
    assert.equal(await p.textContent('#updatesTitle'),'Nevernote');
    assert.equal(await p.textContent('#aboutVersion'),'0.1.3');
    assert.match(await p.textContent('#aboutBuild'),/Built 2026-12-21/);
    assert(await p.isHidden('#downloadUpdate'));
    assert.equal(await p.textContent('#updateStatus'),'');
    await p.click('#checkUpdate');
    assert(await p.isHidden('#preferences'));
    assert(await p.isVisible('#updatesDialog'));
    assert.equal(await p.evaluate(()=>window.last.op),'checkUpdate');
    await p.evaluate(()=>receive({op:'updateResult',data:{newer:true,tag:'0.1.4',latest:'0.1.4',digest:'abc'}}));
    await p.click('#downloadUpdate');
    assert.equal(await p.evaluate(()=>window.last.tag),'0.1.4');
    assert.equal(await p.innerText('#downloadUpdate'), 'Update and Restart');
    assert(await p.isDisabled('#closeUpdates'));
    await p.evaluate(()=>receive({op:'updateResult',error:'Package verification failed.'}));
    assert(await p.isEnabled('#downloadUpdate'));
    assert(await p.isEnabled('#closeUpdates'));
    await p.click('#downloadUpdate');
    await p.evaluate(()=>receive({op:'prepareRestart',generation:7}));
    assert.deepEqual(await p.evaluate(()=>window.last),{op:'updateReady',generation:7,ready:true});
    assert(await p.isVisible('#restartNotice'));
    await p.evaluate(()=>receive({op:'updateAborted',error:'Finish saving.'}));
    assert(await p.isHidden('#restartNotice'));
    assert.equal(await p.textContent('#updateStatus'),'Finish saving.');
    await p.click('#checkUpdate');
    await p.evaluate(()=>receive({op:'updateResult',data:{latest:'0.1.3',newer:false}}));
    assert(await p.isHidden('#downloadUpdate'));
    assert.match(await p.textContent('#updateStatus'),/up to date/);
    await p.click('#closeUpdates');
    assert(await p.isHidden('#updatesDialog'));
    assert.equal(await p.locator('#backupTab,#preferences #backupPanel').count(),0);
    await p.evaluate(()=>window.openBackup());
    assert(await p.isVisible('#backupDialog'));
    assert(await p.isHidden('#preferences'));
    assert(await p.locator('#backupDialog').evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await p.locator('#backupSkip,#backupImport').count(),0);
    assert.equal(await p.inputValue('#backupFrequency'),'daily');
    assert(!(await p.isChecked('#backupEnabled')));
    assert(await p.isDisabled('#backupFrequency'));
    assert(!(await p.isChecked('#backupPlain')));
    await p.check('#backupPlain');
    assert(await p.isVisible('#backupWarning'));
    assert.equal(await p.evaluate(()=>window.ipc.backup.policy.plaintext),true);
    assert(!(await p.isChecked('#backupEnabled')));
    await p.check('#backupEnabled');
    await p.click('#backupChoose');
    assert.equal(await p.innerText('#backupFolder'),'/custom/backups');
    await p.selectOption('#backupFrequency','weekly');
    await p.fill('#backupRecent','12');
    await p.press('#backupRecent','Tab');
    assert.equal(await p.evaluate(()=>window.ipc.backup.policy.recent),12);
    await p.uncheck('#backupEnabled');
    await p.click('#backupNow');
    assert.equal(await p.innerText('#backupCount'),'1');
    await p.evaluate(() => {
      Object.assign(window.ipc.backup, {count:0,last:null,size:null});
      window.dispatchEvent(new Event('focus'));
    });
    assert.equal(await p.innerText('#backupCount'),'0');
    assert.equal(await p.innerText('#backupLast'),'Never');
    assert.equal(await p.innerText('#backupSize'),'—');
    await p.click('#closeBackup');
    assert(await p.isHidden('#backupDialog'));
    await p.evaluate(()=>window.openBackup());
    assert.equal(await p.inputValue('#backupFrequency'),'weekly');
    assert(!(await p.isChecked('#backupEnabled')));
    await p.keyboard.press('Escape');
    assert(await p.isHidden('#backupDialog'));
    await p.evaluate(()=>window.openSettings());
    await p.click('#editorTab');
    assert(await p.isChecked('#floatingToolbar'));
    await p.uncheck('#floatingToolbar');
    assert.equal(await p.evaluate(() => window.ipc.prefs.floatingToolbar), false);
    await p.setViewportSize(normalViewport);
    await p.selectOption('#editorSize', '20');
    await p.click('#listTab');
    await p.uncheck('#showPreview');
    assert.equal(await p.evaluate(() => window.ipc.prefs.editorSize), '20');
    assert.equal(await p.locator('#edit').evaluate((el) => getComputedStyle(el).fontSize), '20px');
    assert.equal(await p.locator('#list small:first-of-type').first().isVisible(), false);
    await p.uncheck('#showDate');
    const rowButton = p.locator('#list > div[data-key] > button:first-child').first();
    assert.equal(await rowButton.evaluate(el => getComputedStyle(el).paddingTop), '7px');
    await p.check('#showDate');
    assert.equal(await rowButton.evaluate(el => getComputedStyle(el).paddingTop), '16px');
    await p.click('#securityTab');
    assert.equal(await p.locator('#rememberVault,#lockedWorkspace').count(),0);
    await p.click('#syncTab');
    assert(await p.isHidden('#sync'));
    assert.equal(await p.innerText('#syncVault'),'Sync now');
    assert(await p.isVisible('#restoreVault'));
    await p.click('#restoreVault');
    assert(await p.isVisible('#restoreHint'));
    await p.click('#vaultCancel');
    assert.equal(await p.locator('#s3Bucket,#s3Folder,#s3Browse,#s3Root,#s3Up,#workspaceList,#newWorkspace').count(),0);
    await p.fill('#s3Path','s3://test-bucket/work/');
    await p.selectOption('#syncProvider','r2');
    assert(await p.isVisible('#r2Account'));
    assert.equal(await p.inputValue('#s3Auth'),'keys');
    assert(await p.isHidden('#s3Profile'));
    assert.equal(await p.innerText('#restoreVault'),'Restore from R2…');
    await p.fill('#r2Account','0123456789abcdef0123456789abcdef');
    await p.fill('#s3Path','r2://test-bucket/work/');
    await p.fill('#s3Access','R2TEST');
    await p.fill('#s3Secret','r2Secret');
    await p.click('#s3Test');
    assert.deepEqual(await p.evaluate(()=>[last.op,last.provider,last.accountId,last.s3Path]),['s3Test','r2','0123456789abcdef0123456789abcdef','r2://test-bucket/work/']);
    await p.selectOption('#syncProvider','aws');
    assert.equal(await p.inputValue('#s3Path'),'s3://test-bucket/work/');
    assert.equal(await p.inputValue('#s3Secret'),'');
    assert(await p.isHidden('#r2Account'));
    await p.selectOption('#s3Auth','keys');
    assert(await p.isHidden('#s3Profile'));
    await p.fill('#s3Access','TESTONLY');
    await p.fill('#s3Secret','testSecret');
    await p.click('#s3Test');
    assert.match(await p.innerText('#s3Result'),/Write passed. Read verified. Test object removed/);
    assert.deepEqual(await p.evaluate(()=>[last.op,last.s3Path,last.auth]),['s3Test','s3://test-bucket/work/','keys']);
    assert.equal(await p.inputValue('#s3Secret'),'testSecret');
    assert(await p.isEnabled('#syncVault'));
    await p.click('#s3SaveKeys');
    assert.equal(await p.inputValue('#s3Secret'),'');
    assert.equal(await p.inputValue('#s3Auth'),'vault');
    await p.click('#syncVault');
    assert.deepEqual(await p.evaluate(()=>[last.auth,last.s3Path,'secretKey' in last]),['vault','s3://test-bucket/work/',false]);
    await p.click('#s3ForgetKeys');
    assert(await p.isVisible('#s3Access'));
    await p.selectOption('#s3Auth','profile');
    await p.evaluate(()=>receive({op:'s3State',data:window.ipc.workspace={config:{s3Path:'s3://shared-example/root/Alice',region:'us-west-2',auth:'vault'}}}));
    assert.equal(await p.inputValue('#s3Path'),'s3://shared-example/root/Alice');
    assert.equal(await p.locator('#s3Region').count(),0);
    assert.equal(await p.inputValue('#syncInterval'),'0');
    await p.selectOption('#syncInterval','5');
    assert.equal(await p.evaluate(()=>last.interval),'5');
    await p.evaluate(()=>receive({op:'s3Progress',data:{stage:'Downloading',done:2,total:5}}));
    await p.evaluate(()=>receive({op:'s3Log',data:{action:'Downloaded',id:'note-42',title:'A <b>note</b>'}}));
    assert.match(await p.textContent('#syncEntries'),/Downloaded · A <b>note<\/b> · ID note-42/);
    assert.equal(await p.locator('#syncEntries b').count(),0);
    assert.equal(await p.locator('#s3Progress').evaluate(el=>el.position),0.4);
    assert(await p.isDisabled('#syncVault'));
    assert.match(await p.innerText('#s3Result'),/Downloading.*2 \/ 5/);
    await p.evaluate(()=>receive({op:'s3Progress',data:{stage:'Receiving deletion from S3',done:4,total:5,deletionsSent:1,deletionsReceived:2}}));
    assert.match(await p.innerText('#s3Result'),/Receiving deletion from S3.*4 \/ 5.*Deletions: 1 sent, 2 received/);
    await p.evaluate(()=>receive({op:'s3Done',data:{uploaded:1,downloaded:2,conflicts:1,deletionsSent:1,deletionsReceived:2}}));
    assert.match(await p.innerText('#s3Result'),/Uploaded 1 · Downloaded 2 · Deletions: 1 sent, 2 received/);
    assert.match(await p.innerText('#s3Result'),/1 conflict copy saved/);
    assert(await p.isHidden('#s3Progress'));
    await p.fill('#s3Path','s3://shared-example/teams');
    await p.click('#prefClose');
    await p.evaluate(()=>receive({op:'s3Progress',data:{stage:'Uploading',done:1,total:3}}));
    assert(await p.isVisible('#syncToast'));
    assert.equal(await p.getAttribute('#syncState','data-state'),'busy');
    assert.equal(await p.locator('#syncState').evaluate(el=>getComputedStyle(el,'::before').animationName),'syncSpin');
    await p.evaluate(()=>receive({op:'s3Done',data:{uploaded:3,downloaded:0}}));
    await p.evaluate(()=>receive({op:'s3Done',data:{uploaded:0,downloaded:0,deletionsSent:1,deletionsReceived:0}}));
    assert.equal(await p.innerText('#syncLabel'),'Synced · Deletions: 1 sent, 0 received');
    await p.evaluate(()=>document.getElementById('s3Path').value='stale');
    await p.keyboard.press('Meta+,');
    await p.click('#syncTab');
    assert.equal(await p.inputValue('#s3Path'),'s3://shared-example/teams');
    assert.equal(await p.inputValue('#syncInterval'),'5');
    assert.equal(await p.inputValue('#s3Auth'),'vault');
    assert.equal(await p.inputValue('#s3Secret'),'');
    await p.evaluate(()=>receive({op:'vaultStatus',security:{encrypted:false}}));
    await p.click('#securityTab');
    await p.click('#enableVault');
    assert.equal(await p.inputValue('#generatedKey'),'test-key');
    await p.fill('#vaultNew','test master password');
    await p.fill('#vaultRepeat','test master password');
    await p.click('#vaultSubmit');
    assert.match(await p.innerText('#vaultError'), /Save your recovery key/);
    await p.click('#vaultCancel');
    await p.click('#syncTab');
    assert.equal(await p.locator('#sidebar #sync').count(), 0);
    assert(await p.isVisible('#restoreVault'));
    assert(await p.isHidden('#syncVault'));
    await p.click('#syncPanel #sync');
    await p.waitForSelector('#folder');
    await p.click('#cancel');
    await p.click('#prefClose');
    await p.keyboard.press('Meta+,');
    await p.waitForSelector('#preferences');
    await p.click('#importTab');
    assert(await p.locator('#defaultImportTags').evaluate(input => {
      const text = document.createRange();
      text.selectNodeContents(input.closest('label').firstChild);
      const label = text.getBoundingClientRect(), field = input.getBoundingClientRect();
      return Math.abs(label.y + label.height / 2 - field.y - field.height / 2) < 2;
    }), 'Import tag label and input should be vertically centered');
    assert.equal(await p.inputValue('#defaultImportTags'), 'Evernote');
    for (const value of ['Work, Reading', '']) {
      await p.fill('#defaultImportTags', value);
      await p.click('#prefClose');
      assert.equal(await p.evaluate(() => window.ipc.prefs.defaultImportTags), value);
      await p.evaluate(() => receive({op:'preferences', data:window.ipc.prefs}));
      await p.evaluate(() => window.openMarkdownImport());
      assert.equal(await p.inputValue('#extraTags'), value);
      await p.fill('#extraTags', 'Only this time');
      await p.click('#cancel');
      await p.evaluate(() => window.dropMarkdown([{name:'Tags.md',text:'Example'}]));
      assert.equal(await p.inputValue('#extraTags'), value);
      await p.click('#cancel');
      await p.keyboard.press('Meta+,');
      assert.equal(await p.inputValue('#defaultImportTags'), value);
    }
    await p.click('#prefReset');
    assert.equal(await p.getAttribute('html','data-theme'),'indigo');
    assert.equal(await p.inputValue('#defaultImportTags'), 'Evernote');
    assert.equal(await p.inputValue('#editorSize'), '16');
    assert(await p.isChecked('#showPreview'));
    assert(await p.isChecked('#floatingToolbar'));
    await p.keyboard.press('Escape');
    await p.keyboard.press('Meta+,');
    await p.click('#syncTab');
    await p.click('#sync');
    await p.waitForSelector('#folder');
    await p.click('#cancel');
    await p.click('#prefClose');
    await p.evaluate(() => window.createNote());
    await p.click('#edit');
    await p.click('#image');
    await p.fill('#imageUrl','file:///private/test.png');
    await p.click('#ok');
    assert.match(await p.innerText('#imageMessage'), /HTTPS/);
    await p.fill('#imageUrl','https://example.org/photo.png');
    await p.press('#imageUrl','Enter');
    const download = await p.evaluate(()=>window.last);
    assert.equal(download.op,'downloadImage');
    await p.evaluate(request => receive({op:'imageResult',request,error:'Invalid image'}),download.request);
    assert.equal(await p.innerText('#imageMessage'),'Invalid image');
    await p.click('#ok');
    const embedded = await p.evaluate(() => {
      const data = document.createElement('canvas').toDataURL();
      receive({op:'imageResult', request:window.last.request, data});
      return data;
    });
    assert.equal(await p.getAttribute('#edit img','src'),embedded);
    await p.fill('#edit','');
    await p.fill('#title', 'Image test');
    await p.click('#edit');
    await p.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 200;
      const blob = await new Promise((resolve) => canvas.toBlob(resolve));
      const data = new DataTransfer();
      data.items.add(new File([blob], 'clipboard.png', { type: 'image/png' }));
      document
        .querySelector('#edit')
        .dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, cancelable: true, bubbles: true }),
        );
    });
    const img = p.locator('#edit img');
    await img.evaluate((img) => {
      img.parentElement.focus();
      document.querySelector('#edit').focus();
    });
    for (const side of [0, 1]) {
      await img.evaluate(
        (img, side) =>
          getSelection().collapse(
            img.parentNode,
            Array.from(img.parentNode.childNodes).indexOf(img) + side,
          ),
        side,
      );
      await p.waitForFunction((side) => {
        const img = document.querySelector('#edit img').getBoundingClientRect(),
          c = document.querySelector('#textCaret').getBoundingClientRect();
        return (
          c.height > 0 && c.height < 30 && Math.abs(c.left - (side ? img.right : img.left)) < 2
        );
      }, side);
    }
    await p.keyboard.type('abc');
    await p.waitForFunction(
      () =>
        document.querySelector('#textCaret').getBoundingClientRect().left >
        document.querySelector('#edit img').getBoundingClientRect().right,
    );
    await p.click('#title');
    assert(await p.isHidden('#textCaret'));
    await img.click();
    assert.equal(await p.getAttribute('#mediaOpen','aria-label'),'Preview image');
    await p.waitForSelector('#bar:not([hidden])');
    await p.waitForFunction(
      () =>
        Math.abs(
          document.querySelector('#imageFrame').getBoundingClientRect().bottom -
            document.querySelector('#edit img').getBoundingClientRect().bottom,
        ) < 1,
    );
    assert.equal(await p.locator('#imageFrame .resizePoint').count(),8);
    const grip = await p.locator('#imageGrip').boundingBox();
    await p.mouse.move(grip.x + 8, grip.y + 8);
    await p.mouse.down();
    await p.mouse.move(grip.x - 192, grip.y - 92, { steps: 6 });
    await p.mouse.up();
    assert.equal((await img.boundingBox()).width, 200);
    for (const mode of ['left', 'right']) {
      await p.click('#imageLayout [data-wrap="' + mode + '"]');
      assert.equal(await img.evaluate((el) => getComputedStyle(el).float), mode);
      const aligned = await img.evaluate((el, mode) => {
        const box = el.getBoundingClientRect();
        const node = document.createTreeWalker(
          document.getElementById('edit'),
          NodeFilter.SHOW_TEXT,
        );
        while (node.nextNode()) {
          if (!node.currentNode.textContent.includes('abc')) continue;
          const r = document.createRange();
          r.selectNodeContents(node.currentNode);
          const t = r.getBoundingClientRect();
          return t.top < box.bottom && (mode === 'left' ? t.left > box.right : t.right < box.left);
        }
      }, mode);
      assert(aligned);
    }
    await p.click('#imageRounded');
    await p.click('#imageShadow');
    assert.equal(await img.evaluate(el=>getComputedStyle(el).borderRadius),'14px');
    assert.notEqual(await img.evaluate(el=>getComputedStyle(el).boxShadow),'none');
    await p.click('#imageRounded');
    await p.click('#imageShadow');
    await p.click('#imageBorder');
    await p.evaluate(() => window.createNote());
    await p.click('#list b:text-is("Image test")');
    assert.equal((await img.boundingBox()).height, 100);
    await img.click();
    assert.equal(await img.getAttribute('data-wrap'), 'right');
    assert.equal(await img.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
    assert.equal(await img.evaluate(el => getComputedStyle(el).borderRadius), '8px');
    await p.click('#imageBorder');
    assert.equal(await img.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
    await p.click('#imageLayout [data-wrap="inline"]');
    assert.equal(await img.evaluate((el) => getComputedStyle(el).float), 'none');
    await p.dblclick('#imageGrip');
    assert.equal((await img.boundingBox()).width, 400);
    const beforePreview = await p.innerHTML('#edit');
    await img.dblclick();
    await p.waitForSelector('#imagePreview[open]');
    await p.click('#previewIn');
    assert.equal(await p.innerText('#previewActual'),'125%');
    assert.equal((await p.locator('#previewImage').boundingBox()).width,500);
    await p.dblclick('#previewImage');
    assert.equal(await p.innerText('#previewActual'),'100%');
    await p.keyboard.press('Escape');
    await p.waitForSelector('#imagePreview',{state:'hidden'});
    assert.equal(await p.innerHTML('#edit'),beforePreview);
    await img.click();
    await p.click('#imageCaption');
    await p.fill('#captionText','Photo <example>');
    await p.click('#ok');
    assert.equal(await p.textContent('#edit [data-caption]'),'Photo <example>');
    await p.evaluate(()=>window.createNote());
    await p.click('#list b:text-is("Image test")');
    assert.equal(await p.textContent('#edit [data-caption]'),'Photo <example>');
    await img.click();
    await p.keyboard.press('Delete');
    assert.equal(await img.count(), 0);
    assert((await p.textContent('#edit')).includes('abc'));
    await p.evaluate(() => document.execCommand('undo'));
    assert.equal(await img.count(), 1);
    assert.equal(await p.textContent('#edit [data-caption]'),'Photo <example>');
    await p.evaluate(() => window.createNote());
    assert.match(await p.innerText('#createdAt'), /^Today at /);
    const created = await p.getAttribute('#createdAt', 'datetime');
    assert(created);
    await p.fill('#title', 'Timestamp test');
    assert.equal(await p.getAttribute('#createdAt', 'datetime'), created);
    assert((await p.getAttribute('#modifiedAt', 'datetime')) > created);
    await p.evaluate(() => receive({ op: 'load', data: window.ipc.notes }));
    assert.equal(await p.getAttribute('#createdAt', 'datetime'), created);
    await p.evaluate(() =>
      receive({
        op: 'load',
        data: { old: { title: 'Legacy', text: '', tags: '', html: '', time: 1700000000000 } },
      }),
    );
    assert.equal(await p.innerText('#createdAt'), 'Unknown');
    assert.equal(
      await p.getAttribute('#modifiedAt', 'datetime'),
      new Date(1700000000000).toISOString(),
    );
    assert.equal(await p.locator('#noteDates button, #noteDates input').count(), 0);
    const listDate = p.locator('#list small:last-child');
    assert.equal(await listDate.innerText(), new Date(1700000000000).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}));
    await p.evaluate(() => {
      const day = new Date();
      day.setDate(day.getDate()-1);
      receive({op:'load',data:{y:{title:'Recent',text:'',tags:'',html:'',time:day.getTime()}}});
    });
    assert.equal(await listDate.innerText(),'Yesterday');
    for (const createdAt of [1718250720000, null]) {
      await p.evaluate(createdAt => receive({op:'load', data:{
        imported:{title:'Imported', text:'', tags:'', html:'', time:1800000000000, modifiedAt:null, createdAt}
      }}), createdAt);
      assert.equal(await listDate.innerText(), createdAt ? new Date(createdAt).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) : 'Unknown');
      assert(await p.locator('#modifiedAt').evaluate(el => el.parentElement.hidden));
    }
    await p.evaluate(() => {
      const base = {text:'', tags:'', html:'', time:500, modifiedAt:null};
      receive({op:'load', data:{
        earlier:{...base, title:'Earlier', createdAt:100},
        edited:{...base, title:'Edited', createdAt:50, modifiedAt:200, time:200},
        later:{...base, title:'Later', createdAt:300},
        unknown:{...base, title:'Unknown', createdAt:null},
      }});
    });
    await p.selectOption('#listSort', 'modifiedAsc');
    assert.deepEqual(await p.locator('#list b').allTextContents(), ['Earlier','Edited','Later','Unknown']);
    await p.selectOption('#listSort', 'modifiedDesc');
    assert.deepEqual(await p.locator('#list b').allTextContents(), ['Later','Edited','Earlier','Unknown']);
    await p.selectOption('#listSort', 'recent');
    const legacy =
      '<div style="width:60%;border-radius:9px;text-align:center">Start</div><div style="text-align:center">↓</div><div style="width:60%;border-radius:9px;text-align:center">End</div>';
    await p.evaluate(
      (html) =>
        receive({
          op: 'load',
          data: {
            chart: {
              title: 'Old flow',
              tags: '',
              time: 1,
              text: 'Start End',
              html:
                '<p>Before</p><div>' +
                html +
                '</div><div data-flow="true">' +
                html +
                '</div><p>After</p>',
            },
          },
        }),
      legacy,
    );
    const charts = p.locator('#edit [data-flow]');
    assert.equal(await charts.count(), 2);
    await charts.first().dblclick();
    assert.equal(await p.inputValue('#steps'), 'flowchart TD\n    S0["Start"] --> S1["End"]');
    await p.fill('#steps', '');
    assert(await p.isDisabled('#ok'));
    await p.fill('#steps', 'flowchart TD\n A --> B[');
    await p.waitForSelector('#diagramStatus.invalid');
    assert(await p.isDisabled('#ok'));
    const diagram = 'sequenceDiagram\n    Alice->>Bob: Review 你好';
    await p.fill('#steps', diagram);
    await p.waitForSelector('#diagramPreview img');
    await p.click('#ok');
    assert.equal(await charts.count(), 2);
    assert.match(await charts.first().innerText(), /Review/);
    await charts.last().dblclick();
    await p.fill('#steps', 'Cancel me');
    await p.click('#cancel');
    await p.evaluate(() => receive({ op: 'load', data: { chart: window.ipc.notes.chart } }));
    assert.equal(await charts.count(), 2);
    assert.match(await p.innerText('#edit'), /Before[\s\S]*Review[\s\S]*After/);
    await charts.first().dblclick();
    assert.equal(await p.inputValue('#steps'), diagram);
    await p.waitForSelector('#diagramPreview img');
    await p.click('#cancel');
    await charts.last().dblclick();
    assert.equal(await p.inputValue('#steps'), 'flowchart TD\n    S0["Start"] --> S1["End"]');
    await p.click('#cancel');
    await p.evaluate(() => window.createNote());
    await p.click('#edit');
    await p.evaluate(() => document.querySelector('#drawing').click());
    const board = p.frameLocator('#boardFrame');
    const rectangle = board.locator('label:has([data-testid="toolbar-rectangle"])');
    await p.waitForSelector("#ok:enabled");
    await p.waitForTimeout(350);
    await rectangle.click();
    const bounds = await board.locator('canvas').first().boundingBox();
    await p.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await p.mouse.down();
    await p.mouse.move(bounds.x + bounds.width / 2 + 100, bounds.y + bounds.height / 2 + 60, {steps:5});
    await p.mouse.up();
    const originalTheme = await p.locator('html').getAttribute('data-theme');
    for (const theme of ['paper','dark',originalTheme]) {
      await p.evaluate(t => document.documentElement.dataset.theme = t, theme);
      const accent = await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ui-accent').trim());
      const surface = board.locator(theme === 'dark' ? '.excalidraw.theme--dark' : '.excalidraw:not(.theme--dark)').first();
      await surface.waitFor();
      assert.equal(await surface.evaluate(el => getComputedStyle(el).getPropertyValue('--color-primary').trim()), accent);
    }
    await p.click('#ok');
    const drawing = p.locator('#edit img[data-drawing]');
    await drawing.waitFor();
    assert.equal(await drawing.getAttribute('data-drawing-paper'),'auto');
    assert.equal(JSON.parse(await drawing.getAttribute('data-drawing')).elements[0].type, 'rectangle');
    await p.fill('#title','Sketch round trip');
    await p.evaluate(() => window.createNote());
    await p.click('#list b:text-is("Sketch round trip")');
    await drawing.click();
    if (!await p.isVisible('#drawing')) await p.click('#moreTools');
    await p.click('#drawing');
    await p.waitForSelector('#drawingPaper:enabled');
    await p.click('#expandDrawing');
    assert.equal((await p.locator('#modal').boundingBox()).width,p.viewportSize().width);
    await p.click('#expandDrawing');
    assert.equal(await p.getAttribute('#expandDrawing','aria-pressed'),'false');
    assert.equal(await p.innerText('#ok'), 'Update');
    assert.equal(await p.inputValue('#drawingPaper'), 'auto');
    await p.selectOption('#drawingPaper','custom');
    await p.fill('#drawingColor','#eeddbb');
    await p.click('#ok');
    await p.waitForSelector('#edit img[data-drawing-paper="custom"]');
    assert.equal(await drawing.count(),1);
    await drawing.dblclick({position:{x:12,y:14}});
    await p.waitForSelector('#drawingColor');
    assert.equal(await p.inputValue('#drawingColor'),'#eeddbb');
    await p.selectOption('#drawingPaper','auto');
    await rectangle.waitFor();
    await p.click('#ok:enabled');
    await p.waitForSelector('#modal', {state:'hidden'});
    assert.equal(await drawing.getAttribute('data-drawing-paper'),'auto');
    assert.equal(JSON.parse(await drawing.getAttribute('data-drawing')).elements.length, 1);
    await p.evaluate(() => window.createNote());
    await p.click('#edit');
    await p.click('#flow');
    assert.equal(await p.inputValue('#diagramTemplate'),'Flowchart');
    await p.waitForSelector('#ok:enabled');
    assert(await p.isChecked('#diagramAuto'));
    const initialFlow = await p.inputValue('#steps');
    assert.equal(await p.inputValue('#diagramLook'),'handDrawn');
    assert.match(initialFlow,/look: handDrawn/);
    const waitDiagram = () => p.waitForSelector('#ok:enabled');
    await waitDiagram();
    const previousTheme = await p.evaluate(()=>document.documentElement.dataset.theme);
    await p.evaluate(()=>document.documentElement.dataset.theme='ocean');
    await waitDiagram();
    await p.selectOption('#diagramLook','handDrawn');
    await waitDiagram();
    assert(await p.isChecked('#diagramAuto'));
    await waitDiagram();
    assert.match(await p.inputValue('#steps'),/style A fill:#cdeaff/);
    await p.click('#zoomIn');
    const nodeA = '.nodeTarget[title="Set colors for A"]';
    await p.click(nodeA);
    await p.click('#nodeColors button[title="Fill #ffe4e6"]');
    await waitDiagram();
    await p.evaluate(()=>document.documentElement.dataset.theme='paper');
    await waitDiagram();
    assert.match(await p.inputValue('#steps'),/style A fill:#ffe4e6/);
    await p.click(nodeA);
    await p.click('#resetNode');
    await waitDiagram();
    assert.match(await p.inputValue('#steps'),/style A fill:#ffdfc4/);
    await p.uncheck('#diagramAuto');
    await waitDiagram();
    assert.doesNotMatch(await p.inputValue('#steps'),/style A /);
    await p.click('#zoomFit');
    await p.evaluate(t=>document.documentElement.dataset.theme=t,previousTheme);
    await p.fill('#steps',initialFlow);
    await waitDiagram();
    const diagramDivider = p.locator('#diagramSplit');
    const normalDiagram = await p.locator('#modal').boundingBox();
    const originalShare = await diagramDivider.getAttribute('aria-valuenow');
    await p.click('#expandDiagram');
    assert.equal((await p.locator('#modal').boundingBox()).width,p.viewportSize().width);
    assert.equal(await p.inputValue('#steps'),initialFlow);
    await p.click('#expandDiagram');
    assert.deepEqual(await p.locator('#modal').boundingBox(),normalDiagram);
    assert.equal(await diagramDivider.getAttribute('aria-valuenow'),originalShare);
    const splitBox = await diagramDivider.boundingBox();
    const splitX = splitBox.x + splitBox.width / 2, splitY = splitBox.y + 60;
    await p.mouse.move(splitX,splitY);
    await p.mouse.down();
    await p.mouse.move(splitX + 85,splitY);
    await p.mouse.up();
    assert(Math.abs((await diagramDivider.boundingBox()).x - splitBox.x - 85) < 2);
    await diagramDivider.press('ArrowLeft');
    assert((await diagramDivider.boundingBox()).x < splitBox.x + 85);
    await diagramDivider.dblclick();
    assert(Math.abs((await diagramDivider.boundingBox()).x - splitBox.x) < 2);
    await p.click('#diagramLayout');
    assert.equal(await p.getAttribute('#diagramLayout','title'),'Switch to side-by-side layout');
    assert.equal(await p.getAttribute('#diagramLayout path','d'),'M12 4v16');
    const horizontal = await diagramDivider.boundingBox();
    assert(horizontal.width > horizontal.height);
    await p.mouse.move(horizontal.x + 80, horizontal.y + 7);
    await p.mouse.down();
    await p.mouse.move(horizontal.x + 80, horizontal.y + 47);
    await p.mouse.up();
    assert(Math.abs((await diagramDivider.boundingBox()).y - horizontal.y - 40) < 2);
    await diagramDivider.dblclick();
    assert(Math.abs((await diagramDivider.boundingBox()).y - horizontal.y) < 2);
    await p.click('#diagramLayout');
    assert.equal(await p.getAttribute('#diagramLayout','title'),'Switch to stacked layout');
    assert.equal(await p.getAttribute('#diagramLayout path','d'),'M3 12h18');
    assert(Math.abs((await diagramDivider.boundingBox()).x - splitBox.x) < 2);
    assert.equal(await p.inputValue('#steps'),initialFlow);
    for (const dir of ['LR','RL','BT','TD']) {
      await p.selectOption('#diagramDirection',dir);
      await p.waitForSelector('#ok:enabled');
      assert.equal(await p.inputValue('#steps'), initialFlow.replace('flowchart TD','flowchart '+dir));
    }
    await p.fill('#steps','%% example\ngraph LR; A --> B');
    assert.equal(await p.inputValue('#diagramDirection'),'LR');
    assert.equal(await p.textContent('#diagramHighlight .hljs-comment'),'%% example');
    assert.equal(await p.textContent('#diagramHighlight .hljs-arrow'),'-->');
    assert.equal(await p.textContent('#diagramHighlight .hljs-type'),'LR');
    const longDiagram = 'graph TD\n' + '%% 中文 <img>\n'.repeat(60) + 'A[' + 'test'.repeat(90) + ']';
    await p.fill('#steps',longDiagram);
    assert.equal(await p.textContent('#diagramHighlight'),longDiagram);
    assert.equal(await p.locator('#diagramHighlight img').count(),0);
    await p.locator('#steps').evaluate(el => { el.scrollTop = el.scrollLeft = 200; });
    await p.waitForFunction(() => {
      const field = document.querySelector('#steps');
      const box = field.getBoundingClientRect();
      const layer = document.querySelector('#diagramHighlight').getBoundingClientRect();
      return field.scrollLeft && field.scrollTop &&
        Math.abs(box.left - layer.left - field.scrollLeft) < 1 &&
        Math.abs(box.top - layer.top - field.scrollTop) < 1;
    });
    await p.fill('#steps',initialFlow);
    for (const name of ['Simple flowchart','Sequence diagram','Class diagram','State diagram','ER diagram','Gantt chart','Pie chart','Flowchart']) {
      await p.selectOption('#diagramTemplate',name);
      assert.equal(await p.inputValue('#diagramLook'),'handDrawn',name);
      assert.equal(await p.isChecked('#diagramAuto'), /flowchart/i.test(name));
      assert.equal(await p.textContent('#diagramHighlight'),await p.inputValue('#steps'));
      assert(await p.locator('#diagramHighlight .hljs-keyword').count(), name);
      assert.equal(await p.isVisible('#diagramDirection'), /flowchart/i.test(name));
      await p.waitForSelector('#diagramPreview img');
      assert(await p.isEnabled('#ok'), name);
      assert.equal(await p.innerText('#zoomFit'),'Fit');
      assert.equal(await p.locator('#diagramLines').evaluate(el=>el.textContent.split('\n').length),
        (await p.inputValue('#steps')).split('\n').length);
      if (name === 'Gantt chart') {
        const dense = (await p.inputValue('#steps')).replace('3day','1day');
        await p.fill('#steps', dense);
        await p.waitForSelector('#ok:enabled');
        const ticks = await p.locator('#diagramPreview img').evaluate(img => {
          const doc = new DOMParser().parseFromString(atob(img.src.split(',')[1]), 'image/svg+xml');
          return Array.from(doc.querySelectorAll('g.grid g.tick'), tick =>
            parseFloat(tick.getAttribute('transform').slice('translate('.length)));
        });
        assert(ticks.length >= 2 && ticks.every((x,i) => !i || x - ticks[i-1] >= 56));
        assert.equal(await p.inputValue('#steps'), dense);
      }
      if (name === 'Pie chart') {
        await p.click('#zoomIn');
        assert.equal(await p.innerText('#zoomFit'),'125%');
        assert(await p.locator('#diagramPreview').evaluate(el=>el.scrollWidth > el.clientWidth));
        await p.click('#zoomFit');
        assert.equal(await p.innerText('#zoomFit'),'Fit');
        await p.click('#zoomOut');
        assert.equal(await p.innerText('#zoomFit'),'75%');
      }
    }
    await diagramDivider.press('ArrowRight');
    await p.click('#diagramLayout');
    await diagramDivider.press('ArrowUp');
    const savedLayout = await p.evaluate(() => window.ipc.prefs.mermaidLayout);
    assert.deepEqual(savedLayout, {side:45, stacked:48, stackedLayout:true});
    await p.click('#ok');
    await p.evaluate(() => receive({op:'preferences', data:JSON.parse(JSON.stringify(window.ipc.prefs))}));
    await charts.first().dblclick();
    assert.equal(await diagramDivider.getAttribute('aria-orientation'),'horizontal');
    assert.equal(await diagramDivider.getAttribute('aria-valuenow'),'48');
    await p.click('#diagramLayout');
    assert.equal(await diagramDivider.getAttribute('aria-valuenow'),'45');
    assert.equal(await p.inputValue('#diagramTemplate'),'Current diagram');
    await p.selectOption('#diagramTemplate','Pie chart');
    await p.fill('#steps','pie\n    "Test" : 1');
    await p.selectOption('#diagramTemplate','Flowchart');
    await p.selectOption('#diagramTemplate','Pie chart');
    assert.equal(await p.inputValue('#steps'),'pie\n    "Test" : 1');
    await p.selectOption('#diagramTemplate','Current diagram');
    assert.equal(await p.inputValue('#steps'),initialFlow);
    assert.equal(await p.inputValue('#diagramLook'),'handDrawn');
    await p.click('#cancel');
    const graph = charts.first().locator('img');
    const savedSource = await charts.first().locator('.mermaidSource').textContent();
    for (const theme of ['dark','ocean',previousTheme]) {
      const old = await graph.getAttribute('src');
      if (await p.evaluate(()=>document.documentElement.dataset.theme) === theme) continue;
      await p.evaluate(t=>document.documentElement.dataset.theme=t,theme);
      await p.waitForFunction(old=>document.querySelector('#edit [data-flow] img').src !== old,old);
      assert.equal(await charts.first().locator('.mermaidSource').textContent(),savedSource);
    }
    await graph.hover();
    assert(await p.isHidden('#imageFrame'));
    await graph.click();
    await p.hover('#title');
    assert(await p.isVisible('#imageLayout'));
    assert.equal(await p.getAttribute('#mediaOpen','aria-label'),'Edit Mermaid diagram');
    await p.click('#diagramExport');
    await p.waitForFunction(()=>window.attachment?.name==='Diagram.svg');
    const svgData = await p.evaluate(()=>atob(window.attachment.data.split(',')[1]));
    assert.match(svgData,/<svg/);
    assert.match(svgData,/background-color:\s*transparent/);
    await p.click('#diagramLarge');
    await p.waitForSelector('#imagePreview[open]');
    await p.click('#previewActual');
    assert.equal(await p.innerText('#previewActual'),'100%');
    await p.click('#previewFit');
    await p.waitForFunction(() => {
      const view = document.getElementById('previewViewport');
      const img = document.getElementById('previewImage');
      return img.width <= view.clientWidth && img.height <= view.clientHeight &&
        (img.width === view.clientWidth || img.height === view.clientHeight);
    });
    await p.keyboard.press('Escape');
    await graph.click();
    assert(await p.isVisible('#imageGrip'));
    assert.equal(await p.locator('#imageFrame').evaluate(el => getComputedStyle(el).borderRadius), '8px');
    await p.click('#title');
    await graph.hover();
    assert(await p.isHidden('#imageFrame'));
    await graph.click();
    assert.equal(await charts.first().evaluate(el => getComputedStyle(el).outlineStyle), 'none');
    assert.equal(await charts.first().evaluate(el => getComputedStyle(el, '::after').content), 'none');
    const handle = await p.locator('#imageGrip').boundingBox();
    const before = (await graph.boundingBox()).width;
    await p.mouse.move(handle.x + 8, handle.y + 8);
    await p.mouse.down();
    await p.mouse.move(handle.x - 12, handle.y + 8, {steps: 4});
    await p.mouse.up();
    const resized = (await graph.boundingBox()).width;
    assert(resized < before);
    await graph.click();
    assert(await p.isHidden('#modal'));
    await graph.dblclick();
    await p.click('#ok');
    assert.equal((await graph.boundingBox()).width, resized);
    await charts.first().evaluate(el => {
      el.insertAdjacentHTML('afterend', 'Diagram wrapping<ol><li>List item</li></ol>');
    });
    for (const side of ['left', 'right']) {
      await graph.click();
      await p.click('#imageLayout [data-wrap="' + side + '"]');
      assert(await charts.first().evaluate((el, side) => {
        const r = document.createRange();
        r.selectNodeContents(el.nextSibling);
        const text = r.getBoundingClientRect();
        const chart = el.getBoundingClientRect();
        const list = el.nextElementSibling.getBoundingClientRect();
        const gap = side === 'left'
          ? Math.min(text.left, list.left) - chart.right
          : chart.left - Math.max(text.right, list.right);
        return text.top < chart.bottom && list.top < chart.bottom && gap >= 27;
      }, side));
    }
    await graph.click();
    await p.click('#imageBorder');
    await graph.dblclick();
    await p.click('#ok');
    await p.evaluate(() => receive({op:'load', data: window.last.notes}));
    assert.equal(await charts.first().getAttribute('data-wrap'), 'right');
    assert.equal(await graph.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
    assert.equal(await graph.evaluate(el => getComputedStyle(el).borderRadius), '8px');
    await graph.click();
    await p.click('#imageBorder');
    assert.equal(await graph.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
    await p.click('#imageLayout [data-wrap="inline"]');
    assert.equal(await charts.first().evaluate(el => getComputedStyle(el).float), 'none');
    await graph.click();
    await p.keyboard.press('Backspace');
    assert.equal(await charts.count(),0);
    assert.equal(await p.locator('#edit .mermaidSource').count(),0);
    assert((await p.textContent('#edit')).includes('Diagram wrapping'));
    await p.evaluate(() => document.execCommand('undo'));
    assert.equal(await charts.count(),1);
    assert.match(await charts.first().textContent(),/Draft article/);
    for (const shortcut of ['Meta+Backslash', 'Control+Backslash']) {
      await p.focus('#edit');
      await p.keyboard.press(shortcut);
      await p.waitForSelector('#sidebar',{state:'hidden'});
      await p.keyboard.press(shortcut);
      await p.waitForSelector('#sidebar',{state:'visible'});
      assert(await p.evaluate(() => document.activeElement.id === 'edit'));
    }
    for (const key of ['Meta+Shift+f', 'Control+Shift+f']) {
      await p.click('#title');
      const width = (await p.locator('#edit').boundingBox()).width;
      await p.keyboard.press('Meta+Backslash');
      await p.waitForSelector('#sidebar',{state:'hidden'});
      assert((await p.locator('#edit').boundingBox()).width > width);
      await p.keyboard.press('Meta+Backslash');
      await p.waitForSelector('#sidebar',{state:'visible'});
      await p.keyboard.press('Meta+Backslash');
      if (key.startsWith('Meta')) await p.focus('#edit');
      await p.keyboard.press(key);
      assert(await p.isHidden('#linkDialog'));
      assert(await p.evaluate(() => document.activeElement.id === 'search'));
      await finishRail();
    }
    await p.evaluate(() => window.createNote());
    await p.fill('#edit','C++ and c++');
    const editorBounds = await p.locator('#edit').boundingBox();
    await p.keyboard.press('Meta+f');
    assert.deepEqual(await p.locator('#edit').boundingBox(), editorBounds);
    await p.fill('#findText','C++');
    assert.equal(await p.innerText('#noteFind output'),'1 / 2');
    await p.keyboard.press('Enter');
    assert.equal(await p.innerText('#noteFind output'),'2 / 2');
    await p.keyboard.press('Shift+Enter');
    assert.equal(await p.innerText('#noteFind output'),'1 / 2');
    await p.keyboard.press('Escape');
    assert(await p.isHidden('#noteFind'));
    assert.deepEqual(await p.locator('#edit').boundingBox(), editorBounds);
    assert.equal(await p.innerText('#edit'),'C++ and c++');
    await p.evaluate(() => {
      const data = {
        long: {title:'Long',tags:'',text:'Needle',html:'<p>Before</p>'.repeat(100)+'<p>Nee<b>dle</b></p>'+'<p>After</p>'.repeat(30),time:10},
        short: {title:'Short',tags:'',text:'Test',html:'<p>Test</p>',time:9}
      };
      window.ipc.notes = data;
      receive({op:'load',data});
    });
    await p.click('#list [data-key="short"] b');
    await p.fill('#search','needle');
    await p.click('#list .result b');
    assert(await p.locator('#edit').evaluate(el=>el.scrollTop>0));
    assert.equal(await p.evaluate(()=>[...CSS.highlights.get('search-result')][0].toString()),'Needle');
    assert.equal(await p.locator('#recentPanel').count(),0);
    await p.fill('#search','');
    await p.click('#list [data-key="short"] b');
    assert.equal(await p.inputValue('#title'),'Short');
    await p.focus('#edit');
    await p.keyboard.press('Meta+=');
    assert.equal(await p.locator('#edit').evaluate(el=>el.style.zoom),'1.1');
    await p.keyboard.press('Meta+0');
    assert.equal(await p.innerHTML('#edit'),'<p>Test</p>');
    await p.evaluate(()=>{
      const el=document.querySelector('#edit');
      el.innerHTML='<pre><code class="language-java"><span>abc</span>\ndef\nxyz</code></pre>';
      const c=el.querySelector('code');
      getSelection().setBaseAndExtent(c.firstChild.firstChild,1,c.lastChild,3);
    });
    await p.keyboard.press('Tab');
    assert.equal(await p.textContent('#edit pre'),'    abc\n    def\nxyz');
    await p.keyboard.press('Shift+Tab');
    assert.equal(await p.textContent('#edit pre'),'abc\ndef\nxyz');
    await p.dblclick('#edit pre');
    await p.fill('#source','abc\ndef');
    await p.locator('#source').selectText();
    await p.keyboard.press('Tab');
    assert.equal(await p.inputValue('#source'),'    abc\n    def');
    await p.keyboard.press('Shift+Tab');
    assert.equal(await p.inputValue('#source'),'abc\ndef');
    await p.click('#cancel');
    await p.evaluate(() => {
      const data = Object.fromEntries(['A','B','C','D','E'].map((title, i) =>
        [title, {title, tags:'', text:title === 'D' ? 'other' : 'match', html:'', time:100-i}]));
      window.ipc.notes = data;
      receive({op:'load', data});
    });
    await p.selectOption('#listSort', 'title');
    async function deleteAndCheck(title, expected) {
      const row = p.locator('#list > [data-key="' + title + '"]');
      await row.locator('b').click();
      await row.hover();
      await row.locator('.noteMore').click();
      await p.click('#noteTrash');
      await p.click('#ok');
      await p.waitForSelector('#list .removing', { state: 'detached' });
      assert.equal(await p.inputValue('#title'), expected);
      assert.equal(await p.innerText('#list :is(.selected,.active) b'), expected);
      assert.equal(await p.evaluate(() => document.activeElement.closest('[data-key]')?.dataset.key), expected);
    }
    await deleteAndCheck('B','C');
    await p.fill('#search','match');
    await deleteAndCheck('C','E');
    await deleteAndCheck('E','A');
    await p.fill('#search','');
    await p.selectOption('#listSort', 'recent');
    const data = {
      a: {title:'First', tags:'', html:'Alpha', text:'Alpha', time:1},
      b: {title:'Second', tags:'', html:'Beta', text:'Beta', time:2},
    };
    await p.evaluate(data => {
      window.ipc.notes = data;
      receive({op:'load', data});
    }, data);
    for (let i = 0; i < 2; i++) {
      await p.click('#edit');
      await p.waitForSelector('#bar:not([hidden])');
      await p.locator('#list b').filter({hasText:'First'}).click();
      assert(await p.evaluate(() => document.activeElement.closest('#list') !== null &&
        !document.querySelector('#edit').contains(getSelection().anchorNode)));
      await p.waitForSelector('#bar',{state:'hidden'});
      assert(await p.isHidden('#textCaret'));
    }
    await p.locator('#list b').filter({hasText:'First'}).dblclick();
    assert.equal(await p.evaluate(() => window.opened.id), 'a');
    await p.fill('#search', 'Second');
    await p.locator('#list .result b').dblclick();
    assert.equal(await p.evaluate(() => window.opened.id), 'b');
    const child = await b.newPage();
    child.setDefaultTimeout(4000);
    await child.evaluate(data => {
      window.standaloneNote = 'a';
      window.standaloneTitle = 'First';
      window.ipc = { postMessage(raw) {
        const msg = JSON.parse(raw);
        if (msg.op === 'load') queueMicrotask(() => receive({op:'load',data:{a:data.a}}));
        if (msg.op === 'noteIndex') queueMicrotask(() => receive({op:'noteIndex',data:{b:{title:'Second',tags:'Test',time:2}}}));
        const reply = result => queueMicrotask(() => receive({op:'exportResult',data:result}));
        if (msg.op === 'exportFolder') reply({folder:'/test/notes'});
        if (msg.op === 'exportBegin') reply({files:msg.titles.map(title => title+'.md')});
        if (msg.op === 'exportSource') reply({source:data[msg.id]});
        if (msg.op === 'exportNote') {
          if (msg.file === 'Second.md') window.secondExport = msg;
          reply({done:msg.last,path:'test'});
        }
        if (msg.op === 'save') window.changes = msg.notes;
      }};
    }, data);
    const childHtml = fs.readFileSync('src/index.html','utf8');
    // Check the initial layout before the editor bundle can hide the sidebar.
    await child.setContent(childHtml);
    assert.equal(await child.inputValue('#title'), 'First');
    assert(await child.isHidden('#edit'));
    assert(await child.isHidden('#sidebar'));
    await child.setContent(childHtml.replace('/*bundle*/', () => fs.readFileSync('src/bundle.js','utf8')));
    assert.equal(await child.inputValue('#title'), 'First');
    await child.evaluate(() => window.openMarkdownExport());
    await child.selectOption('#exportScope', 'all');
    await child.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText: async text=>{window.copiedText=text;}
    }}));
    await child.check('#exportClipboard');
    assert(await child.isHidden('#exportDestination'));
    await child.click('#startExport');
    await child.waitForFunction(()=>window.copiedText?.includes('Beta'));
    assert.match(await child.evaluate(()=>window.copiedText),/title: "First"/);
    await child.selectOption('#exportFormat','html');
    await child.click('#startExport');
    await child.waitForFunction(()=>window.copiedText.startsWith('<!doctype html>'));
    assert.match(await child.evaluate(()=>window.copiedText),/First[\s\S]*Beta|Beta[\s\S]*First/);
    await child.selectOption('#exportFormat','pdf');
    assert(await child.isDisabled('#exportClipboard'));
    assert(await child.isDisabled('#startExport'));
    await child.selectOption('#exportFormat','md');
    await child.click('#chooseExportFolder');
    await child.click('#startExport');
    assert(await child.evaluate(() => JSON.stringify(window.secondExport)?.includes('Beta')));
    await child.keyboard.press('Escape');
    await child.keyboard.press('Meta+Backslash');
    assert(await child.isHidden('#sidebar'));
    assert(await child.isHidden('#sidebarToggle'));
    await child.evaluate(() => document.querySelector('#edit').innerHTML='<p>Hel<strong>lo</strong></p>');
    await child.focus('#edit');
    await child.keyboard.press('Meta+f');
    await child.fill('#findText','hello');
    assert.equal(await child.evaluate(()=>CSS.highlights.get('note-current').values().next().value.toString()),'Hello');
    await child.keyboard.press('Escape');
    assert(await child.evaluate(()=>document.activeElement.id==='edit'));
    await child.fill('#edit', 'Changed in child');
    await p.evaluate(changes => noteChanges(changes), await child.evaluate(() => window.changes));
    assert.equal(await p.inputValue('#title'), 'Second');
    await p.fill('#search', '');
    await p.locator('#list b').filter({hasText:'First'}).click();
    assert.equal(await p.innerText('#edit'), 'Changed in child');
    await p.fill('#title', 'Changed in main');
    await child.evaluate(changes => noteChanges(changes), await p.evaluate(() => window.ipc.notes));
    assert.equal(await child.inputValue('#title'), 'Changed in main');
    await child.close();
    await p.hover('#list .active');
    await p.click('#list .active .noteMore');
    await p.click('#noteTrash');
    assert.match(await p.innerText('#label'), /Changed in main/);
    const modalAnimation = () => p.locator('#modal').evaluate(el => getComputedStyle(el).animationName);
    assert.equal(await modalAnimation(), 'confirmNoteIn');
    await p.click('#cancel');
    assert.equal(await p.locator('#list b').count(), 2);
    const other = p.locator('#list > div[data-key="b"]');
    const more = other.locator('.noteMore');
    const titleBox = await other.locator('b').boundingBox();
    await other.hover();
    assert.deepEqual(await other.locator('b').boundingBox(),titleBox);
    await other.hover();
    await more.click();
    await p.hover('#noteOpen');
    assert.equal(await more.evaluate(el=>getComputedStyle(el).opacity),'1');
    assert.equal(await p.inputValue('#title'),'Changed in main');
    await p.keyboard.press('Escape');
    assert(await p.isHidden('#noteMenu'));
    assert.equal(await p.locator('#list .deleteNote').count(),0);
    await other.click({button:'right'});
    assert(await p.isHidden('#noteMenu'));
    await other.hover();
    await more.click();
    await p.click('#noteOpen');
    assert.equal(await p.evaluate(()=>window.opened.id),'b');
    await other.hover();
    await more.click();
    await p.click('#noteExport');
    assert.equal(await p.inputValue('#exportScope'),'current');
    assert.equal(await p.textContent('#exportScope option:checked'),'Second');
    await p.selectOption('#exportFormat','md');
    await pickExportFolder();
    assert(await p.isDisabled('#exportScope'));
    await p.click('#startExport');
    await p.waitForFunction(()=>document.querySelector('#exportReport').textContent.includes('Exported'));
    assert.deepEqual(await p.evaluate(()=>window.exportFiles),['Second.md']);
    await p.click('#cancelExport');
    assert.equal(await p.inputValue('#title'),'Changed in main');
    await other.hover();
    await more.click();
    await p.click('#noteTrash');
    assert.match(await p.innerText('#label'), /Second/);
    await p.click('#cancel');
    assert.equal(await p.locator('#list .removing').count(),0);
    await p.fill('#search', 'Second');
    await p.hover('#list b');
    await p.click('#list .result .noteMore');
    await p.click('#noteTrash');
    assert.match(await p.innerText('#label'), /Second/);
    await p.click('#ok');
    assert.equal(await p.inputValue('#title'), 'Changed in main');
    assert(await p.evaluate(() => window.ipc.notes.b.deleted && !window.ipc.notes.a.deleted));
    assert(await p.locator('#list .removing').evaluate(el => el.inert && el.getAnimations().length === 1));
    await p.waitForSelector('#list .removing', {state:'detached'});
    assert.equal(await p.innerText('#count'),'0 Results');
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.fill('#search', '');
    assert.equal(await p.innerText('#list b'), 'Changed in main');
    await p.hover('#list .active');
    await p.click('#list .active .noteMore');
    await p.click('#noteTrash');
    assert.equal(await modalAnimation(), 'none');
    await p.click('#ok');
    assert(await p.evaluate(() => window.ipc.notes.a.deleted));
    assert.equal(await p.locator('#list .removing').count(),0);
    await p.emulateMedia({reducedMotion:'no-preference'});
    assert.equal(await p.locator('#importMarkdown').count(), 0);
    assert(await p.isVisible('#overview'));
    await p.click('#openTrash');
    assert.equal(await p.innerText('#trashCount'),'2');
    await p.click('#emptyTrash');
    await p.click('#purgeCancel');
    await p.locator('#trashRows button').filter({hasText:'Restore'}).first().click();
    assert.equal(await p.innerText('#trashCount'),'1');
    assert(await p.isVisible('#edit'));
    await p.click('#openTrash');
    await p.click('#emptyTrash');
    await p.click('#purgeConfirm');
    assert(await p.isDisabled('#emptyTrash'));
    await p.click('#closeTrash');
    await p.evaluate(()=>{
      receive({op:'vaultStatus',security:{encrypted:true}});
      receive({op:'s3Status',data:{pending:2,lastSync:1700000000000}});
      receive({op:'s3Schedule',data:{active:true,nextAt:1800000000000}});
    });
    await p.click('#syncState');
    assert.equal(await p.innerText('#pendingSync'),'2');
    assert.match(await p.innerText('#lastSync'),/2023/);
    assert.match(await p.innerText('#nextSync'),/2027/);
    await p.click('#prefClose');
    await p.fill('#edit','');
    await p.keyboard.type('/');
    assert.equal(await p.textContent('#edit'),'/');
    assert(await p.isVisible('#blocks'));
    await p.keyboard.press('Escape');
    assert(await p.isHidden('#blocks'));
    assert.equal(await p.textContent('#edit'),'/');
    await p.keyboard.type(' / /usr/local // abc/def');
    assert.equal((await p.innerText('#edit')).replaceAll('\u00a0',' '),'/ / /usr/local // abc/def');
    assert(await p.isHidden('#blocks'));
    await p.fill('#edit','');
    await p.keyboard.type('/todo');
    await p.keyboard.press('Enter');
    assert(!(await p.textContent('#edit')).includes('/todo'));
    async function checkTaskCaret() {
      assert(await p.evaluate(() => {
        const selection = getSelection();
        const box = document.querySelector('#edit .task:last-of-type input');
        const caret = selection.getRangeAt(0).getBoundingClientRect();
        const bounds = box.getBoundingClientRect();
        return selection.isCollapsed && selection.anchorNode === box.nextSibling &&
          caret.left > bounds.right && caret.top < bounds.bottom && caret.bottom > bounds.top;
      }));
    }
    await checkTaskCaret();
    await p.keyboard.type('Buy milk');
    await p.keyboard.press('Enter');
    assert.equal(await p.locator('#edit .task').count(),2);
    await checkTaskCaret();
    await p.keyboard.press('Enter');
    assert.equal(await p.locator('#edit .task').count(),1);
    await p.click('#edit .task input');
    await p.evaluate(()=>{
      const editor = document.querySelector('#edit');
      editor.insertAdjacentHTML('beforeend',
        '<img src="data:image/png;base64,YWJj"><a data-attachment="data:text/plain;base64,ZA==" data-filename="a b.txt">file</a>'+
        '<pre><code class="language-java">int x;</code></pre>'+
        '<div data-flow="true"><span class="mermaidSource">graph TD; A-->B</span></div>');
      editor.dispatchEvent(new Event('input'));
      window.openMarkdownExport();
    });
    await pickExportFolder();
    await p.click('#startExport');
    await p.waitForFunction(()=>document.querySelector('#exportReport').textContent.includes('Exported'));
    const exported = await p.evaluate(()=>window.exported);
    assert.match(exported.markdown,/- \[x\] Buy milk/);
    assert.match(exported.markdown,/\.assets\/1-image.png/);
    assert.match(exported.markdown,/\.assets\/2-a%20b.txt/);
    assert.deepEqual(exported.assets.map(a=>a.bytes),['YWJj','ZA==']);
    assert.match(exported.markdown,/java\nint x;/);
    assert.match(exported.markdown,/mermaid\ngraph TD; A-->B/);
    for (const format of ['html','pdf']) {
      await p.selectOption('#exportFormat', format);
      assert.equal(await p.isVisible('#pdfHint'), format==='pdf');
      await p.click('#startExport');
      await p.waitForFunction(ext=>window.exported.file.endsWith('.'+ext) &&
        document.querySelector('#exportReport').textContent.includes('Exported'),format);
      const doc = await p.evaluate(()=>window.exported);
      assert.match(doc.html,/<!doctype html>/i);
      assert.match(doc.html,/Buy milk/);
      assert.match(doc.html,/data:image\/png;base64,YWJj/);
      assert.match(doc.html,/\.assets\/1-a(?:%20| )b.txt/);
      assert.match(doc.html,/int x;/);
      assert.doesNotMatch(doc.html,/data-attachment|<script|mermaidSource/);
      assert.deepEqual(doc.assets.map(a=>a.bytes),['ZA==']);
    }
    await p.click('#cancelExport');
    await p.evaluate(()=>window.createNote());
    await p.click('#edit');
    await p.click('#checkboxTool');
    assert.equal(await p.locator('#edit .task').count(),1);
    await checkTaskCaret();
    await p.keyboard.type('First');
    assert.equal((await p.textContent('#edit .task')).trim(),'First');
    await p.fill('#edit','');
    async function importFile(body, extra) {
      await p.evaluate(() => window.openMarkdownImport());
      assert.equal(await modalAnimation(), 'dialogIn');
      assert(await p.isDisabled('#ok'));
      await p.evaluate(text=>window.markdownReply({name:'Reading.md',text}),body);
      assert.equal(await p.inputValue('#extraTags'), 'Evernote');
      if (extra !== undefined) await p.fill('#extraTags', extra);
      await p.click('#ok');
      await p.waitForSelector('#bar',{state:'hidden'});
      assert(await p.isHidden('#textCaret'));
      assert(await p.evaluate(() => !document.activeElement.matches('#edit,#title') &&
        !document.querySelector('#edit').contains(getSelection().anchorNode)));
    }
    await p.click('#edit');
    await p.keyboard.type('Previous selection');
    await importFile('---\nsource: https://example.org/story?a=1&b=2#intro\ncreated: June 12, 2024 10:52 PM\n---\n**Example**');
    assert.equal(await p.innerText('#chips button:first-child'), 'Evernote');
    assert.equal(await p.inputValue('#title'),'Reading');
    assert(await p.locator('#modifiedAt').evaluate(el => el.parentElement.hidden));
    assert.match(await p.innerText('#createdAt'),/2024/);
    assert.equal(await p.innerText('#edit strong'),'Example');
    await p.click('#edit strong');
    await p.waitForSelector('#bar:not([hidden])');
    assert(await p.evaluate(() => document.activeElement.id === 'edit'));
    const origin = 'https://example.org/story?a=1&b=2#intro';
    assert.equal(await p.innerText('#edit > p:last-child'), 'Source: ' + origin);
    assert.equal(await p.getAttribute('#edit > p:last-child a','href'),origin);
    await importFile('---\ntitle: Test import\ncreated: 2020-12-23\nupdated: 2024-06-13T03:52:00Z\ntags:\n - Books\n - C++\n---\n# Heading','books, Evernote');
    assert.equal(await p.locator('#chips > span').count(),3);
    assert.equal(await p.innerText('#edit h1'),'Heading');
    assert.equal(await p.getAttribute('#modifiedAt','datetime'),'2024-06-13T03:52:00.000Z');
    await importFile('No metadata', '');
    assert.equal(await p.locator('#chips > span').count(), 0);
    assert.equal(await p.innerText('#createdAt'),'Unknown');
    assert(await p.locator('#modifiedAt').evaluate(el => el.parentElement.hidden));
    assert.equal(await p.locator('#list b:text-is("Reading")').count(),2);
    await p.evaluate(() => window.openMarkdownImport());
    await p.click('#cancel');
    assert.equal(await p.innerText('#edit'),'No metadata');
    await p.fill('#title', 'Edited after import');
    assert(await p.isVisible('#modifiedAt'));
    assert(await p.getAttribute('#modifiedAt', 'datetime'));
    const sampleRoot = 'imports-from-obsidian/Obsidian2NerverNote/Evernote';
    const vimPath = 'imports-from-obsidian/Obsidian2NerverNote/Evernote/手把手教你把Vim改装成一个IDE编程环境(图文) - 吴垠的专栏 - 博客频道 - CSDN.NET.md';
    const vimSource = fs.existsSync(vimPath) ? fs.readFileSync(vimPath, 'utf8') :
      '修改 ~/.vimrc 文件\nsyntax enable\n在~/.vim/syntax/c.vim中添加';
    await importFile(vimSource);
    assert.equal(await p.locator('#edit del').count(), 0);
    const vimText = await p.innerText('#edit');
    for (const part of ['~/.vimrc', 'syntax enable', '~/.vim/syntax/c.vim'])
      assert(vimText.includes(part), part);
    await importFile('~/src 和 ~/.vimrc\n~~removed~~ 和 `~~literal~~`');
    assert.deepEqual(await p.locator('#edit del').allTextContents(), ['removed']);
    assert.equal(await p.innerText('#edit code'), '~~literal~~');
    const vuePath = sampleRoot + '/Vue.js 学习.md';
    const vueSource = fs.existsSync(vuePath) ? fs.readFileSync(vuePath,'utf8') :
      'Example\n<script>\nvar vm = new Vue({})\n</script>\n\n<div v-html=“message”><div>\n\n<http://www.runoob.com/vue2/vue-class-style.html>';
    await importFile(vueSource);
    const vueText = await p.innerText('#edit');
    assert((await p.innerText('#edit')).includes('</script>'));
    assert.equal(await p.locator('#edit pre code.language-xml').count(),fs.existsSync(vuePath) ? 3 : 1);
    if (fs.existsSync(vuePath)) {
      for (const part of ['unpkg.com/vue/dist/vue.js', 'this.site +', '<h1>site : {{site}}</h1>', 'v-on:submit.prevent', 'v-else-if', 'v-for=', 'this.meters = val * 1000'])
        assert(vueText.includes(part), part);
    }
    assert(vueText.includes('var vm = new Vue('));
    assert(vueText.includes('<div v-html=“message”><div>'));
    assert.equal(await p.locator('#edit script, #edit [v-html]').count(),0);
    assert.equal(await p.locator('#edit a[href="http://www.runoob.com/vue2/vue-class-style.html"]').count(),1);
    const launchName = 'One Step Debug.launch';
    const sampleFile = sampleRoot + '/' + launchName + '.md';
    const launchFile = sampleRoot + '/_resources/One_Step_Debug.launch.resources/' + launchName;
    const localSample = fs.existsSync(sampleFile) && fs.existsSync(launchFile);
    const launchData = 'data:application/octet-stream;base64,' +
      (localSample ? fs.readFileSync(launchFile) : Buffer.from('<launchConfiguration/>')).toString('base64');
    await p.evaluate(images=>window.images=images,{[launchName]:launchData});
    await importFile(localSample ? fs.readFileSync(sampleFile,'utf8') : '![[One Step Debug.launch]]');
    assert.deepEqual(await p.evaluate(()=>window.paths),[[launchName]]);
    await p.click('#edit a[data-filename="One Step Debug.launch"]');
    assert(await p.evaluate(data=>window.attachment.data === data,launchData));
    const pdfPage = await b.newPage();
    await pdfPage.setContent('<p style="break-after:page">One</p><p>Two</p>');
    const droppedPdf = (await pdfPage.pdf()).toString('base64');
    await pdfPage.close();
    await p.evaluate(() => window.createNote());
    await p.fill('#title','Dropped files');
    await p.click('#edit');
    await p.evaluate(data => {
      const files = new DataTransfer();
      const canvas = document.createElement('canvas');
      const png = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c=>c.charCodeAt(0));
      files.items.add(new File([png],'photo.PNG'));
      files.items.add(new File(['中文\nTest'],'drop.txt'));
      files.items.add(new File([Uint8Array.from(atob(data), c=>c.charCodeAt(0))],'drop.pdf'));
      const edit = document.querySelector('#edit'), rect = edit.getBoundingClientRect();
      edit.dispatchEvent(new DragEvent('drop',{dataTransfer:files,clientX:rect.left+35,clientY:rect.top+35}));
    },droppedPdf);
    await p.click('#edit [data-filename="drop.txt"]');
    assert.equal(await p.textContent('#fileBody'),'中文\nTest');
    await p.click('#fileClose');
    await p.evaluate(() => window.createNote());
    await p.click('#list b:text-is("Dropped files")');
    await p.waitForSelector('#edit img[src^="data:image/png;base64,"]');
    assert.equal(await p.locator('#edit a[data-attachment]').count(),2);
    await p.click('#edit [data-filename="drop.pdf"]');
    await p.click('#fileNext');
    await p.waitForSelector('#fileStatus:text-is("2 / 2")');
    await p.click('#fileSave');
    assert.equal(await p.evaluate(()=>window.attachment.data.split(',')[1]),droppedPdf);
    await p.click('#fileClose');
    const zip = 'data:application/octet-stream;base64,YWJj';
    await p.evaluate(zip=>window.images={'Evernote/_resources/中文.resources/Archive.zip':zip,'mockito-extensions.zip':zip},zip);
    await importFile('![[Evernote/_resources/中文.resources/Archive.zip]]\n![[mockito-extensions.zip]]\n[Download](mockito-extensions.zip)\n![[missing.pdf]]\n`![[skip.zip]]`');
    assert.deepEqual(await p.evaluate(()=>window.paths),[['Evernote/_resources/中文.resources/Archive.zip','mockito-extensions.zip','missing.pdf']]);
    assert.equal(await p.locator('#edit a[data-attachment]').count(),3);
    assert.match(await p.innerText('#edit'),/Attachment: missing.pdf/);
    await p.click('#edit a[data-filename="Archive.zip"]');
    assert.deepEqual(await p.evaluate(()=>window.attachment),{op:'saveAttachment',name:'Archive.zip',data:zip});
    const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    await p.evaluate(png=>window.images={'a b.png':png},png);
    await importFile('![test](a%20b.png)\n\n![[a b.png|125]]\n\n```\n![[skip.png]]\n```');
    assert.deepEqual(await p.evaluate(()=>window.paths),[['a b.png']]);
    assert.equal(await p.locator('#edit img[src^="data:"]').count(),2);
    assert.equal(await p.locator('#edit img').last().evaluate(el=>el.style.width),'125px');
    await p.evaluate(()=>{window.openMarkdownImport();window.markdownReply({name:'Images.md',text:'![[folder/missing.png]]'});});
    await p.setInputFiles('#imageFiles',{name:'missing.png',mimeType:'image/png',buffer:Buffer.from(png.split(',')[1],'base64')});
    await p.click('#ok');
    assert.equal(await p.locator('#edit img').getAttribute('src'),png);
    await p.evaluate(() => window.createNote());
    await p.click('#list b:text-is("Images")');
    assert.equal(await p.locator('#edit img').getAttribute('src'),png);
    await p.locator('#edit img').evaluate(img=>img.decode());
    await p.evaluate(()=>{
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['---\ntags: [Books]\n---\nFirst draft'],'Drop.md'));
      const row = document.querySelector('#list b');
      for (const type of ['dragover','drop'])
        row.dispatchEvent(new DragEvent(type,{dataTransfer,bubbles:true,cancelable:true}));
    });
    await p.waitForSelector('#modal[open] #markdownFile');
    assert.match(await p.innerText('#importPreview'), /Books/);
    await p.fill('#extraTags','My notes');
    await p.evaluate(()=>window.dropMarkdown({name:'Replacement.md',text:'---\ncreated: 2024-01-02\n---\n![[a b.png]]'}));
    assert.equal(await p.inputValue('#extraTags'),'My notes');
    assert.match(await p.innerText('#importPreview'), /2024/);
    await p.click('#ok');
    assert.equal(await p.inputValue('#title'),'Replacement');
    assert.equal(await p.locator('#edit img').getAttribute('src'),png);
    assert.equal(await p.innerText('#chips button:first-child'),'My notes');
    await p.evaluate(() => {
      const data = Object.fromEntries(Array.from({length:80}, (_,i)=>['n'+i,{
        title:'Note '+i, text:'Body', html:'<p>Body</p>', time:100+i, tags:''
      }]));
      receive({op:'load',data});
      const list = document.querySelector('#list');
      list.scrollTop = list.querySelector('.active').getBoundingClientRect().top < innerHeight ? list.scrollHeight : 0;
    });
    await p.click('#edit');
    assert(await p.evaluate(() => {
      const list = document.querySelector('#list');
      const row = list.querySelector('.active').getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      return row.top >= bounds.top && row.bottom <= bounds.bottom && document.activeElement.id === 'edit';
    }));
    await p.evaluate(() => window.createNote());
    await p.fill('#title','Soft line breaks');
    await p.click('#edit');
    await p.evaluate(()=>{
      const el=document.querySelector('#edit');
      el.style.fontSize='14px';
      el.style.setProperty('--editor-spacing','2');
    });
    await p.keyboard.type('Alpha');
    await p.keyboard.press('Shift+Enter');
    await p.keyboard.type('Beta');
    await p.keyboard.press('Enter');
    await p.keyboard.type('Gamma');
    const checkSpacing = async () => {
      const tops = await p.evaluate(() => {
        const walker = document.createTreeWalker(document.querySelector('#edit'), NodeFilter.SHOW_TEXT);
        const result = [];
        while (walker.nextNode()) {
          const r = document.createRange();
          r.selectNodeContents(walker.currentNode);
          result.push(r.getBoundingClientRect().top);
        }
        return result;
      });
      assert.equal(tops.length, 3);
      assert(tops[1]-tops[0] <= 19);
      assert(tops[1] > tops[0] && tops[2]-tops[1] > tops[1]-tops[0]+4);
    };
    await checkSpacing();
    await p.evaluate(() => window.createNote());
    await p.click('#list b:text-is("Soft line breaks")');
    await checkSpacing();
    for (const tag of ['', 'div', 'p']) {
      await p.evaluate(tag => {
        const edit = document.querySelector('#edit');
        edit.innerHTML = (tag ? '<'+tag+'>configure</'+tag+'>' : 'configure') + '<div>make<br>make install</div>';
        edit.focus();
        getSelection().collapse(edit.lastChild.firstChild,0);
      },tag);
      await p.keyboard.press('Backspace');
      assert.equal(await p.innerText('#edit'),'configuremake\nmake install');
      assert(await p.evaluate(()=>getSelection().anchorOffset===9));
      await p.keyboard.press('Meta+z');
      assert.equal(await p.locator('#edit br').count(),1);
    }
    await p.evaluate(() => {
      const edit = document.querySelector('#edit');
      edit.innerHTML = '<p>configure</p><p><span>make<br></span><span>make install</span></p>';
      edit.focus();
      getSelection().collapse(edit.lastChild.lastChild.firstChild,0);
    });
    await p.waitForSelector('#textCaret');
    assert((await p.locator('#textCaret').boundingBox()).height <= 17);
    const lines = await p.locator('#edit span').evaluateAll(spans => spans.map(s=>s.getBoundingClientRect().top));
    assert(Math.abs(lines[1]-lines[0]-18) < 1);
    await importFile('**First**\nSecond\r\nThird\n\nNext paragraph\n\n```text\none\ntwo\n```');
    assert.equal(await p.locator('#edit p').count(), 2);
    assert.equal(await p.locator('#edit p:first-child br').count(), 2);
    assert.equal(await p.locator('#edit pre br').count(), 0);
    assert.equal(await p.locator('#edit p').first().innerText(), 'First\nSecond\nThird');
    await p.fill('#title','Imported soft breaks');
    await p.evaluate(() => window.createNote());
    await p.click('#list b:text-is("Imported soft breaks")');
    assert.equal(await p.locator('#edit p:first-child br').count(), 2);
    await p.evaluate(()=>{
      const dataTransfer = new DataTransfer();
      for(const [name,text] of [['One.md','---\ntags: [First]\n---\nAAA'],['Two.md','---\ntags: [Second]\n---\nBBB'],['Invalid.md','---\ntags: [\n---\nfail']])
        dataTransfer.items.add(new File([text],name));
      document.querySelector('#list').dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));
    });
    await p.waitForSelector('#importPreview:has-text("2 of 3 files ready")');
    await p.fill('#extraTags','Batch');
    await p.click('#ok');
    const imported = await p.evaluate(()=>Object.values(window.ipc.notes).filter(n=>n.tags?.includes('Batch')));
    assert.deepEqual(imported.map(n=>[n.title,n.tags,n.text.trim()]),[['One','First, Batch','AAA'],['Two','Second, Batch','BBB']]);
    console.log('Wiki and context menu tests passed');
  } finally {
    await b.close();
  }
})();
