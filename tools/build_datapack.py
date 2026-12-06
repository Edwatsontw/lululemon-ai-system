"""
重建內建資料包（js/datapack.js）

用法：在網站資料夾執行
    python tools/build_datapack.py

規則：
- data/ 底下每個資料夾代表一個資料類別，資料夾名稱開頭的數字就是類別編號，
  例如「1-財務與營運資料」= 類別 1（類別名稱定義在 js/config.js 的 dataCategories）。
- 支援 .txt .md .csv .json .pdf。PDF 會以原檔交給 AI（可讀圖表），文字檔直接帶入內容。
- data/檔案說明.json 可為每個檔案寫一句說明（顯示在資料庫頁面），沒寫也可以。
- 每次重建都會產生新的版本號，使用者下次開啟網站時會自動換成新資料。
"""
import base64, json, os, re, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')
OUT = os.path.join(ROOT, 'js', 'datapack.js')
TEXT_EXT = {'.txt', '.md', '.csv', '.json'}

def main():
    desc_path = os.path.join(DATA, '檔案說明.json')
    desc = json.load(open(desc_path, encoding='utf-8')) if os.path.exists(desc_path) else {}
    files, total = [], 0
    for folder in sorted(os.listdir(DATA)):
        full = os.path.join(DATA, folder)
        m = re.match(r'^(\d+)', folder)
        if not os.path.isdir(full) or not m:
            continue
        cat = int(m.group(1))
        for name in sorted(os.listdir(full)):
            p = os.path.join(full, name)
            ext = os.path.splitext(name)[1].lower()
            if not os.path.isfile(p) or (ext not in TEXT_EXT and ext != '.pdf'):
                continue
            b = open(p, 'rb').read()
            item = {'name': name, 'cat': cat, 'desc': desc.get(name, ''), 'size': len(b),
                    'path': f'data/{folder}/{name}'}
            if ext == '.pdf':
                item['kind'] = 'pdf'; item['b64'] = base64.b64encode(b).decode()
            else:
                item['kind'] = 'text'; item['text'] = b.decode('utf-8-sig').replace('\r\n', '\n')
            files.append(item); total += len(b)
            print(f'  類別 {cat}｜{name}（{len(b) // 1024} KB）')
    if not files:
        sys.exit('data/ 底下沒有找到任何資料檔案。')
    version = time.strftime('%Y%m%d-%H%M%S')
    js = ('/* 內建資料包（由 tools/build_datapack.py 自動產生，請勿手動編輯）。\n'
          ' * 原始檔案在 data/ 資料夾；要增減資料，請修改 data/ 後重新執行該工具。 */\n'
          'window.DATA_PACK = ' + json.dumps({'version': version, 'files': files}, ensure_ascii=False) + ';\n')
    open(OUT, 'w', encoding='utf-8').write(js)
    print(f'完成：{len(files)} 份檔案，共 {total / 1048576:.1f} MB，版本 {version}')
    if total > 15 * 1048576:
        print('⚠️ 資料超過 15 MB，加上前面步驟的結果可能超過 Gemini 單次請求上限（約 20 MB）。')

if __name__ == '__main__':
    main()
