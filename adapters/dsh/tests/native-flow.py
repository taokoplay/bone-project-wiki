"""Verify the shared original panel in an isolated DSH Web session, without model calls."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import uuid
from playwright.sync_api import expect, sync_playwright, TimeoutError

base_url = os.environ['DSH_TEST_URL'].rstrip('/')
state_file = os.environ['DSH_TEST_STORAGE_STATE']
expected_workspace = os.environ.get('DSH_TEST_WORKSPACE')
output = Path(os.environ['DSH_TEST_OUTPUT_DIR']); output.mkdir(parents=True, exist_ok=True)
repo = Path(__file__).resolve().parents[3]
nonce = uuid.uuid4().hex[:8]
results, errors, snapshots, calls = {}, [], [], []


def arguments(request):
    try:
        return json.loads(request.post_data or '{}').get('payload', {}).get('args', {})
    except (ValueError, TypeError):
        return {}


def payload(request):
    try:
        return json.loads(arguments(request).get('request', '{}'))
    except (ValueError, TypeError):
        return {}


with tempfile.TemporaryDirectory(prefix='wiki-native-', dir=os.environ.get('PI_SCRATCH_DIR')) as temporary:
    fixtures = Path(temporary)
    workbook = fixtures / 'sample.xlsx'
    subprocess.run([os.environ.get('DSH_TEST_NODE', 'node'), '-e',
                    "require('node:fs').writeFileSync(process.argv[1],require(process.argv[2]).makeWorkbook())",
                    str(workbook), str(repo / 'tests/xlsx-fixtures.cjs')], check=True)
    html = fixtures / 'index.html'
    html.write_text('<!doctype html><html><meta charset="utf-8"><body><h1>Local preview</h1>'
                    '<button onclick="this.textContent=\'Interaction passed\'">Test interaction</button></body></html>')
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=os.environ.get('DSH_TEST_BROWSER_CHANNEL', 'chrome'), headless=True)
        context = browser.new_context(storage_state=state_file, viewport={'width': 1700, 'height': 1080})
        page = context.new_page(); page.set_default_timeout(12000)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda request: calls.append(request)
                if request.method == 'POST' and '/api/boneWiki/invoke' in request.url else None)
        def observe(response):
            if '/api/boneWiki/invoke' in response.url and payload(response.request).get('action') == 'snapshot':
                outer = response.json().get('result', {})
                if outer.get('ok'):
                    snapshots.append(json.loads(outer['value']))
        page.on('response', observe)
        page.add_locator_handler(page.get_by_role('dialog', name='开始使用'),
                                 lambda _: page.get_by_role('dialog', name='开始使用').get_by_role('button', name='关闭', exact=True).click())
        try:
            page.goto(base_url, wait_until='domcontentloaded')
            opener = page.get_by_role('button', name='打开右侧边栏', exact=True)
            root = page.locator('.bone-wiki-original:visible')
            try:
                root.or_(opener).first.wait_for(timeout=3000)
            except TimeoutError:
                page.get_by_role('button', name='新建会话', exact=True).first.click(); opener.wait_for()
            if opener.is_visible(): opener.click()
            guide = page.get_by_role('button', name='项目知识库 管理文档、决策与项目记忆')
            root.or_(guide).first.wait_for()
            if guide.is_visible(): guide.click()
            root.wait_for(); expect(root.locator('.plugin-version')).to_have_text('v0.2.1')
            assert snapshots, 'No authoritative project snapshot was observed'
            workspace = Path(snapshots[-1]['workspacePath']).resolve()
            if expected_workspace:
                assert workspace == Path(expected_workspace).resolve()
            else:
                scratch = Path(os.environ['PI_SCRATCH_DIR']).resolve()
                assert workspace.is_relative_to(scratch), 'Mutations require an owned scratch project'
            results['projectAssertionPassed'] = True
            host_language = page.locator('html').get_attribute('lang')
            init = root.get_by_role('button', name='初始化知识库', exact=True)
            if init.count(): init.click()
            expect(root.get_by_role('tab')).to_have_text(['知识库', '记忆'])
            results['originalTwoTabsAndVersion'] = True
            root.locator('.btn-new-note').click()
            title, body = root.locator('.note-title-input'), root.locator('.note-content-input')
            record_title = f'独立验收文档 {nonce}'
            with page.expect_response(lambda response: payload(response.request).get('action') == 'save'
                                      and payload(response.request).get('title') == record_title) as saved:
                title.fill(record_title)
                body.fill('# Invoice rules\n\nInvoice retention is **36 days**.\n\n中文原文。')
            entry = json.loads(saved.value.json()['result']['value'])['entry']
            title_node, body_node = title.element_handle(), body.element_handle()
            held = []
            def hold_save(route):
                value = payload(route.request)
                if value.get('action') == 'save' and value.get('content') == 'First pending draft.' and not held:
                    held.append(route)
                    root.evaluate('(node)=>node.dataset.testSaveHeld="true"')
                else: route.continue_()
            page.route('**/api/boneWiki/invoke', hold_save)
            with page.expect_request(lambda request: payload(request).get('content') == 'First pending draft.'):
                body.fill('First pending draft.')
            expect(root).to_have_attribute('data-test-save-held', 'true')
            assert held
            content = '# Invoice rules\n\nInvoice retention is **36 days**.\n\nTyped while saving.'
            body.fill(content); body.focus(); body.evaluate('(node)=>node.setSelectionRange(8, 18)')
            with page.expect_response(lambda response: payload(response.request).get('content') == content) as final_save:
                held[0].continue_()
            latest_entry = json.loads(final_save.value.json()['result']['value'])['entry']
            assert latest_entry['recordId'] == entry['recordId']
            assert title_node.evaluate('(node)=>node.isConnected') and body_node.evaluate('(node)=>node.isConnected')
            assert body.evaluate('(node)=>[node.selectionStart,node.selectionEnd]') == [8, 18]
            expect(body).to_be_focused(); expect(body).to_have_value(content)
            results['autosaveKeepsEditorFocusAndSelection'] = True
            root.locator('.sidebar-toggle').click(); expect(root.locator('.library')).to_be_hidden()
            assert body_node.evaluate('(node)=>node.isConnected')
            root.locator('.sidebar-toggle').click(); expect(root.locator('.library')).to_be_visible()
            results['sidebarCollapseKeepsEditor'] = True
            with page.expect_response(lambda response: payload(response.request).get('action') == 'save'
                                      and payload(response.request).get('title') == record_title + ' renamed') as renamed:
                title.fill(record_title + ' renamed')
            renamed_entry = json.loads(renamed.value.json()['result']['value'])['entry']
            assert renamed_entry['recordId'] == entry['recordId'] and 'renamed.md' in renamed_entry['path']
            root.get_by_role('button', name='只读模式', exact=True).click()
            expect(root.locator('.article')).to_contain_text('Invoice retention is 36 days.')
            root.locator('.sidebar-search-input').fill('retention')
            expect(root.locator('.record.tree-item')).to_contain_text([record_title])
            results['readingSearchAndFilenameUpdate'] = True
            root.locator('.document-memory-editor > summary').click()
            memory_title = f'验收发票保留规则 {nonce}'
            root.locator('[name=memoryTitle]').fill(memory_title)
            root.locator('[name=memorySummary]').fill('发票保留期限为 36 天，调整期限前核验原文。')
            root.locator('[name=readWhen]').fill('调整发票保留期限时读取完整规则。')
            root.locator('[name=confirmDocument]').check()
            with page.expect_response(lambda response: payload(response.request).get('action') == 'remember') as remembered:
                root.locator('.document-memory-form button[type=submit]').click()
            remember_result = remembered.value.json()['result']
            assert remember_result['ok'], remember_result.get('error')
            assert json.loads(remember_result['value'])['linked']
            expect(root.locator('.notice')).to_contain_text('文档已保存，记忆已关联')
            root.get_by_role('tab', name='记忆', exact=True).click()
            expect(root.locator('.memory-overview')).to_be_visible()
            root.locator('[name=memoryQuery]').fill('发票保留')
            root.locator('.mo-preview-form button[type=submit]').click()
            expect(root.locator('.mo-preview-output')).to_contain_text('36 天')
            root.locator('.mo-main-memory > summary').click()
            expect(root.locator('.mo-main-content')).to_contain_text(memory_title)
            assert (workspace / '.bone-project-wiki/memory/MEMORY.md').read_text().startswith('<!-- bone-project-wiki:main-memory:v1')
            results['mainMemoryFileAndRoutes'] = True
            results['sourceLinkAndRecallPreview'] = True
            def menu(name):
                root.locator('header .menu-trigger').click()
                root.get_by_role('menuitem', name=name, exact=True).click()
            menu('个人偏好')
            root.locator('textarea[name=content]').fill(f'Prefer concise fixture notes: {nonce}.')
            root.get_by_role('button', name='保存偏好', exact=True).click()
            expect(root.locator('.notice')).to_contain_text('已保存')
            results['originalPreferencesEntry'] = True
            root.get_by_role('tab', name='知识库', exact=True).click()
            for file, kind in [(workbook, 'attachment'), (html, 'prototype')]:
                menu('导入文件')
                root.locator('input[name=title]').fill(f'{kind} fixture {nonce}')
                root.locator('[data-select=kind] .select-trigger').click()
                root.locator(f'.popover [role=option][data-value={kind}]').click()
                root.locator('input[type=file]:not([webkitdirectory])').set_input_files(str(file))
                expect(root.locator('.file-list')).to_contain_text(file.name)
                root.locator('.editor button[type=submit]').click()
                if file == workbook:
                    expect(root.get_by_text('采购物料表', exact=True)).to_be_visible()
                    expect(root.get_by_text('25.00', exact=True)).to_be_visible()
                    results['originalXlsxPreview'] = True
                else:
                    iframe = root.locator('iframe.preview'); expect(iframe).to_have_count(1)
                    assert iframe.get_attribute('sandbox') == 'allow-scripts'
                    frame = iframe.content_frame
                    frame.get_by_role('button', name='Test interaction').click()
                    expect(frame.get_by_role('button', name='Interaction passed')).to_be_visible()
                    results['originalOpaqueOriginHtmlPreview'] = True
            assert page.locator('html').get_attribute('lang') == host_language
            assert page.evaluate('window.pluginBridge === undefined && window.wikiUi === undefined')
            results['hostGlobalsAndLanguageUnchanged'] = True
            assert not errors, errors
            results['pageErrors'] = errors
            root.screenshot(path=str(output / 'native-original-panel.png'))
            (output / 'native-result.json').write_text(json.dumps(results, indent=2) + '\n')
            print(json.dumps(results, ensure_ascii=False, indent=2))
        except Exception:
            page.screenshot(path=str(output / 'native-failure.png'))
            raise
        finally:
            browser.close()
