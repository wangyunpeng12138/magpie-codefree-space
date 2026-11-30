# CodeFree Space provider for magpie

闈炲畼鏂规彃浠讹紝澶嶇敤**鏈満宸茬粡鐧诲綍鐨?CodeFree Space锛堢爺鍙戜簯 IDE锛夎处鍙?*锛岃 magpie 灏嗗叾妯″瀷鎻愪緵缁欏叾浠栧鎴风銆傛彃浠堕€氳繃閫嗗悜 Space 鐨勯壌鏉冧笌鑱婂ぉ鍗忚锛岀洿鎺ヨ鍙?Space 钀界洏鐨勭櫥褰曟€侊紝鏃犻渶閲嶅鎵撳紑 Space 鐧诲綍銆傚弬鑰?[magpie 鎻掍欢鎺ュ彛](https://usemagpie.ai/docs/plugins) 涓?OpenCode 1.x/2.x 鎻掍欢缁撴瀯銆?
鍗忚閫傞厤鍩轰簬 Windows 鐗?CodeFree Space `1.127.0`锛坄D:\app\Srdcloud CodeFree\CodeFreeSpace.exe` 涓€渚х殑 `resources\app` 浜х墿锛夈€傛病鏈変緷璧栧叾浠?npm 鍖咃紝涓嶅惎鍔ㄩ澶栦唬鐞嗘湇鍔°€?
## 瀹夎

鍏堝畨瑁呭苟鎵撳紑 CodeFree Space锛岀敤鑷繁鐨勭爺鍙戜簯璐﹀彿瀹屾垚涓€娆＄櫥褰曘€傛彃浠堕渶瑕佽鍙栧綋鍓嶇敤鎴锋湰鏈虹殑 Space 鍏ㄥ眬鐘舵€佸簱锛屼笉闄勫甫璐﹀彿鎴栭搴︺€?
濡傛灉缁堢涓彲浠ョ洿鎺ヨ繍琛?`magpie`锛屾墽琛岋細

```powershell
magpie plugin add github:CenturySee/magpie-codefree-space
magpie plugin login codefree-space
magpie plugin
```

Windows 榛樿瀹夎鐩綍涓嬩篃鍙互杩欐牱璋冪敤锛?
```powershell
$magpieBin = "$env:LOCALAPPDATA\Programs\magpie\magpie.com"
& $magpieBin plugin add github:CenturySee/magpie-codefree-space
& $magpieBin plugin login codefree-space
& $magpieBin plugin
```

涔熷彲浠ュ湪 magpie 鎻掍欢椤甸潰鐨勨€滄坊鍔犳彃浠垛€濅腑杈撳叆 `github:CenturySee/magpie-codefree-space`锛屽啀閫夋嫨鈥滆鍙栨湰鏈?CodeFree Space 鐧诲綍鎬佲€濄€傝嫢缁堢鎻愮ず閫夋嫨鐧诲綍鏂瑰紡锛岄€夋嫨璇ラ」鍗冲彲銆傚垵娆″畨瑁呭悗濡傛彃浠跺姞杞芥垨鐩綍鏈埛鏂帮紝閲嶅惎 magpie銆?
浠?GitHub 涓嬭浇 ZIP 鐨勭敤鎴凤紝闇€鍏堣В鍘嬶紝鍐嶆坊鍔犲寘鍚?`package.json` 鐨勬枃浠跺す锛屼緥濡?`magpie plugin add ./magpie-codefree-space-main`銆傛湰鍦扮洰褰曚細琚師鏍峰姞杞斤紝瀹夎鍚庤淇濈暀璇ョ洰褰曘€?
浠撳簱锛歔CenturySee/magpie-codefree-space](https://github.com/CenturySee/magpie-codefree-space)銆傚綋鍓嶉€氳繃 GitHub 鍒嗗彂锛屽皻鏈彂甯?npm 鍖呫€備粎楠岃瘉杩?Windows 11锛涘叾浠栫郴缁熷皻鏈獙璇併€?
## 鐧诲綍鏂瑰紡

### 鏂瑰紡 A锛堥粯璁わ級锛氳鍙?Space 鐨?`state.vscdb`

Space 鐧诲綍鍚庢妸鐢ㄦ埛缂撳瓨鍐欏叆 VSCode 椋庢牸鐨?SQLite 鐘舵€佸簱锛?
```text
%APPDATA%\CodeFree\User\globalStorage\state.vscdb
```

鎻掍欢鐢ㄥ唴缃殑闆朵緷璧栧彧璇昏В鏋愬櫒璇诲彇 `ItemTable` 涓殑 `srdcloud.codefree-ide`锛堢敤鎴风紦瀛橈細`cfToken`銆乣refreshToken`銆乣X-Cf-AppId` 绛夛級涓?`srdcloud.srdcloud-chat-agent`锛堟湇鍔＄淇℃伅涓庢ā鍨嬪揩鐓э級锛屾寜 Space 鍘熸湁鐨?`refresh_x_cf_token` 娴佺▼鑷姩鍒锋柊銆備护鐗岃疆鎹㈠悗浼氬師鏍峰啓鍥炶搴擄紙鍔犻攣 `state.vscdb.magpie.lock`锛宍BEGIN IMMEDIATE` 浜嬪姟锛夛紱鑻ョ鐩樹笂鐨勫埛鏂颁护鐗屽凡涓嶅湪宸茬煡闆嗗悎锛圫pace 鑷閲嶆柊鐧诲綍/鍒锋柊锛夛紝鎻掍欢鏀惧純鍐欏洖锛屼互 Space 鐨勭姸鎬佷负鍑嗐€?
### 鏂瑰紡 B锛氱嫭绔嬬櫥褰曪紙涓嶄緷璧?Space 杩涚▼锛?
涓嶆兂淇濇寔 Space 鐧诲綍鎬佹椂锛屽彲鐢?PKCE 鐙珛鐧诲綍锛屽啓鍏ワ細

```text
%USERPROFILE%\.codefree-space\auth.json
```

```powershell
node scripts/login.mjs
```

鑴氭湰浼氭墦寮€娴忚鍣ㄥ畬鎴愮爺鍙戜簯鎺堟潈锛屾垚鍔熷悗鍐欏叆涓婅堪鏂囦欢锛涙彃浠惰繛鎺ユ椂浼樺厛璇诲彇瀹冦€?
鍙敤鐜鍙橀噺锛歚MAGPIE_CODEFREE_SPACE_DB`锛堟寚瀹?`state.vscdb` 璺緞锛夈€乣MAGPIE_CODEFREE_SPACE_AUTH_FILE`锛堟寚瀹氱櫥褰曟枃浠讹級銆乣MAGPIE_CODEFREE_SPACE_APP`锛堟寚瀹?Space 瀹夎鏍圭洰褰曪級銆乣MAGPIE_CODEFREE_SPACE_VERSION`锛堣鐩?clientVersion锛岄粯璁?`1.127.0`锛夈€乣MAGPIE_CODEFREE_SPACE_SUB_SERVICE`锛堣鐩?subService锛岄粯璁?`codefree-ide-agent-external`锛夈€?
## 鍑嵁瀹夊叏

magpie 淇濆瓨鐨?key 浠呭寘鍚?*鏈湴寮曠敤**锛堟潵婧愩€佹枃浠惰矾寰勪笌璐﹀彿 ID锛夛紝涓嶅寘鍚闂护鐗屾垨鍒锋柊浠ょ墝銆傝闂护鐗屼粎缂撳瓨鍦ㄦ彃浠惰繘绋嬪唴锛屼笉钀界洏銆傚埛鏂颁护鐗屽缁堢暀鍦?Space 鑷繁鐨勫瓨鍌ㄦ垨 `auth.json` 涓紝鎻掍欢鎸夊師鏍煎紡鍐欏洖銆傜鍚嶅瘑閽ワ紙`signingSecret`锛夊彧浠?Space 鏈湴鍔犲瘑閰嶇疆锛坄.srd.encrypt`锛孉ES-256-GCM锛夋垨鐧诲綍鏂囦欢璇诲彇锛屼笉鍐欏叆浠讳綍鍏朵粬浣嶇疆銆傛墍鏈夊 `srdcloud.cn` 浠ュ绔欑偣鐨勮姹傞兘浼氳鎷掔粷銆?
## 鏀寔鑼冨洿

- 鍔ㄦ€佹ā鍨嬬洰褰曪紙`/api/aebackend/modelmanager/v1/assistant/models`锛夛紝澶辫触鏃跺洖閫€鍒?`state.vscdb` 涓殑妯″瀷蹇収銆?- OpenAI Chat Completions銆佹祦寮?SSE銆佸伐鍏疯皟鐢ㄤ笌宸ュ叿缁撴灉娑堟伅閫忎紶銆?- 鑷姩鍒锋柊銆佸苟鍙戝幓閲嶃€佷护鐗岃繃鏈熸彁鍓?120 绉掑埛鏂帮紱401 鍚庢渶澶氶噸璇曚竴娆★紱429 绛変笂娓搁敊璇繚鎸佸師鐘舵€佺爜銆?- 浠庣洰褰曟槧灏勬ā鍨嬬殑鎬濊€冦€佸浘鐗囪兘鍔涳紱鍏蜂綋鍙敤鎬т粛鐢变笂娓稿喅瀹氥€?- 浠呭畼鏂圭敓浜с€乨ev銆乼est 绔欑偣锛涙嫆缁濆悜鍏朵粬绔欑偣鍙戦€佸嚟鎹紝鎷掔粷 HTTP 閲嶅畾鍚戙€?- 涓嶅疄鐜扮嫭绔嬬綉椤电櫥褰曘€丼RDCLOUD 鐜鎵樼鐧诲綍銆侀搴︽煡璇㈡垨姣忔棩绛惧埌銆?- 妯″瀷 API 浣跨敤 Chat Completions锛汻esponses銆丄nthropic 绛夊鎴风鍗忚鐢?magpie 杞崲銆?- 涓嶅亣閫犲厤璐逛环鏍硷紱瀹為檯棰濆害鍜岃璐规部鐢ㄧ爺鍙戜簯璐﹀彿锛岃皟鐢ㄤ細娑堣€楄处鍙烽搴︺€?
## 妯″瀷鍒楄〃

杩炴帴鎴愬姛鍚庯紝妯″瀷浠?`codefree-space/<modelName>` 鍑虹幇鍦?magpie 鐨勬ā鍨嬪垪琛ㄤ腑銆傚湪 magpie 鐨?Agents 椤甸潰涓虹洰鏍囧鎴风閫夋嫨妯″瀷锛屽苟鍚姩鏂颁細璇濄€備緥濡傦紙鏈満璐﹀彿瀹炴祴蹇収锛屼互鏈嶅姟鍣ㄥ疄鏃剁洰褰曚负鍑嗭級锛?
```text
codefree-space/Auto
codefree-space/GLM-5.3
codefree-space/Qwen3.8-27B
codefree-space/DeepSeek-V4.1-Flash-1017
codefree-space/TeleXing4.0-29B-A4B
```

鐩綍浼樺厛鍙栬嚜涓?Space 鐩稿悓鐨勫鎴风绾ф帴鍙?`/api/acbackend/modelmgr/v1/clients/codefree-ide/versions/{鐗堟湰}`锛堣繑鍥炲畬鏁存竻鍗曪級锛涜鎺ュ彛涓嶅彲鐢ㄦ椂鎵嶉€€鍥?`/api/aebackend/modelmanager/v1/assistant/models`锛堟竻鍗曡緝灏戯紝浠呭惈 Auto 涓?Qwen3.8-27B锛夛紝鏈€鍚庡洖閫€鍒?`state.vscdb` 涓殑妯″瀷蹇収銆俙visible: false`銆乣policyState: "disabled"` 绛?Space 鑷韩涔熶細闅愯棌鐨勬潯鐩笉浼氬嚭鐜板湪鍒楄〃涓€?
鍏朵粬瀹㈡埛绔篃鍙互杩炴帴 magpie 鐨?`http://127.0.0.1:3425/v1`锛屼娇鐢ㄤ笂杩版ā鍨?ID銆傜綉鍏宠璇佹寜 magpie 鐨勮缃厤缃€?
## 楠岃瘉

```powershell
node --test                    # 妯℃嫙娴嬭瘯锛氫复鏃?fixture 鏁版嵁搴撲笌鍋?fetch锛屼笉璇荤湡瀹炵櫥褰曟€?node scripts/smoke.mjs         # 瀹為檯璇诲彇鏈満鐧诲綍鎬侊細鍒锋柊浠ょ墝骞惰幏鍙栨ā鍨嬬洰褰?node scripts/smoke.mjs --chat  # 棰濆杩涜涓€娆℃渶灏忔祦寮忔ā鍨嬭皟鐢紝娑堣€楀皯閲忛搴?node scripts/magpie-smoke.mjs  # 涓存椂 magpie 閰嶇疆鐩綍瀹夎銆佺櫥褰曘€佸惎鍔ㄧ綉鍏冲苟璋冪敤锛涗娇鐢ㄧ鍙?13426
```

妯℃嫙娴嬭瘯涓嶈鍙栫湡瀹炵櫥褰曟枃浠躲€傚疄闄呴獙璇佸彧杈撳嚭妯″瀷鍚嶃€丠TTP 鐘舵€佸強鐭洖绛旓紝涓嶈緭鍑哄嚟鎹€傞泦鎴愭祴璇曚娇鐢ㄤ复鏃?magpie 閰嶇疆鐩綍锛屼絾浠ょ墝杞崲浠嶄細鍐欏洖鐪熷疄 `state.vscdb`锛堟垨 `auth.json`锛夈€?
2026-11-30 鏈満楠岃瘉鐜锛歐indows 11銆丆odeFree Space 1.127.0锛坅rtifactVersion 1.5.1锛夈€丯ode 22.23.2銆傚凡閫氳繃 11 椤规ā鎷熸祴璇曪紙鍚湡瀹?`state.vscdb` 甯冨眬鐨?fixture銆佹孩鍑洪〉涓庡啓鍥炶矾寰勶級锛屼互鍙婂疄闄呮ā鍨嬬洰褰曡幏鍙栥€傞獙璇佹湡闂存湭鍦ㄧ敤鎴锋棩甯镐娇鐢ㄧ殑 magpie 涓畨瑁呮垨鍚敤姝ゆ彃浠躲€?
## 鍗歌浇

```powershell
magpie plugin remove codefree-space
```

鍗歌浇鍚?`~/.codefree-space/auth.json`锛堣嫢鐢ㄨ繃鏂瑰紡 B锛変笌 Space 鑷韩鏁版嵁涓嶅彈褰卞搷锛涗笉鍐嶉渶瑕佹椂鍙墜鍔ㄥ垹闄?`auth.json`銆?