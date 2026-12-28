# 配信サイト・API 設定ガイド

コメント受信と映像送信は個別に設定できます。両方を使う場合は、それぞれの手順を行います。コメントだけなら配信キーは不要です。

## 最初に確認すること

- コメントを読む場合は YouTube では Google の API キー、X では付属の拡張機能、Twitch では公開チャンネルのログイン名を使います。
- 映像を送る方法は2通りです。OBS から送る場合はパネルの「OBS ブラウザソース用 URL」でコピーし、OBS のブラウザソースに追加します。配信サービスの設定は OBS 側で行い、アプリ側の配信開始ボタンは押しません。
- 直接送る場合は下の「直接配信」を使います。直接配信先は同時に1つです。内蔵の録画機能だけなら配信キーは不要です。
- 初回起動後、start.bat と同じフォルダの config.yaml をテキストエディターで開きます。下の例は既存の同名項目を書き換えるための見本です。chat や stream を二重に作らず、インデントには半角スペースを使います。
- 保存後に起動用ターミナルで Ctrl+C を押して終了し、再起動します。パネルの再読み込みだけでは接続設定は更新されません。コメントへの自動返信を試す前に llm.provider とモデルも確認してください。dummy の返事は定型文です。

## YouTube

### ライブチャットの受信

1. [Google Cloud の API ライブラリ](https://console.cloud.google.com/apis/library/youtube.googleapis.com)でプロジェクトを選択または作成し、YouTube Data API v3 を有効にします。
2. [認証情報](https://console.cloud.google.com/apis/credentials)で「認証情報を作成」から「API キー」を選択します。キーの編集画面で API の制限を YouTube Data API v3 に絞り、保存します。
3. API キーは環境変数 YOUTUBE_API_KEY に設定し、chat.youtube.api_key は空欄にします。Windows ではスタートメニューから「環境変数」を検索し、ユーザー環境変数に追加した後、新しいターミナルから起動します。手元の config.yaml の api_key への直接入力も可能ですが、平文で保存されます。
4. YouTube Studio で対象ライブの視聴用 URL をコピーし、video に入力します。チャンネルの URL や配信管理画面の URL は使えません。11文字の動画IDでも指定できます。

~~~yaml
chat:
  youtube:
    enabled: true
    api_key: ""
    video: "https://www.youtube.com/watch?v=XXXXXXXXXXX"
    mode: stream
~~~

5. チャットが有効なライブで受信を確認します。新しい配信枠では video を更新します。接続できない場合は公開範囲、ライブ開始状況、キーの制限と API の利用上限を確認してください。通信環境で gRPC が使えない場合は mode を poll にできます。OAuth ログインや書き込みには対応していません。

### 映像を送る

[YouTube Studio](https://studio.youtube.com/)で「作成」からライブ配信を選び、エンコーダ配信の設定画面を開きます。ストリーム URL とストリームキーを確認し、下の「直接配信」に進みます。初回はライブ配信の有効化が必要な場合があります。公開範囲と自動開始設定を事前に確認してください。

[Google 公式の API 利用手順](https://developers.google.com/youtube/v3/getting-started?hl=ja) ・ [エンコーダ配信](https://support.google.com/youtube/answer/2907883?hl=ja)

## X

### コメントの受信

この版では X Developer の API キーや Bearer Token は使いません。任意の Chrome 拡張が対象ページ上の通信と表示内容からコメントを読み取ります。公式 API 連携ではないため、サイト側の変更で動かなくなる場合があります。利用規約と拡張機能のアクセス権を確認してから導入してください。

1. Chrome のアドレス欄に chrome://extensions を入力し、デベロッパーモードを有効にします。
2. 「パッケージ化されていない拡張機能を読み込む」で extensions/x-chat-bridge フォルダを選びます。表示された32文字の拡張機能IDをコピーします。
3. 以下の extension_id を自分のIDで置き換え、保存してアプリを再起動します。

~~~yaml
chat:
  x:
    enabled: true
    extension_id: "ここに拡張機能IDを貼り付ける"
~~~

4. 拡張機能のポップアップで接続先を http://127.0.0.1:8876 に合わせ、送信をオンにします。ポートを変更した場合は同じ番号にします。自分のライブ配信ページを開き直し、コメント欄を表示して受信件数を確認します。
5. 接続できない場合は拡張機能IDの一致を確認します。使い終わったら拡張機能自体をオフにしてください。

### 映像を送る

[Media Studio](https://studio.x.com/) で Producer が利用できる場合は、Sources から新規ソースを作成します。種類に RTMP を選び、名前と地域を設定します。ソース詳細で RTMPS または RTMP の URL とストリームキーを取得し、「直接配信」に設定します。Producer の配信作成画面で同じソースを選び、プレビューと公開設定を確認します。Producer を利用できない場合、開発者用 API キーだけではこの方法で配信できません。

[X 公式の Producer ガイド](https://help.x.com/en/using-x/how-to-use-live-producer)

## Twitch

### 公開チャットの受信

1. チャンネル URL が https://www.twitch.tv/example の場合、channel に example と入力します。表示名ではなくログイン名を使います。

~~~yaml
chat:
  twitch:
    enabled: true
    channel: "example"
~~~

2. アプリを再起動し、実際に新着コメントがパネルに表示されることを確認します。この版は匿名の IRC 読み取りを試みます。Client ID や OAuth トークンの入力欄はありません。認証が求められる環境では利用できません。接続表示だけでは受信成功を判断できません。

### 映像を送る

[クリエイターダッシュボード](https://dashboard.twitch.tv/) の設定から配信設定を開き、プライマリストリームキーを確認します。[配信サーバー一覧](https://stream.twitch.tv/ingests/)から送信先を選び、URL の /app までを stream.url に設定します。末尾の /{stream_key} は含めません。キーは別に設定します。映像の送信と同時に公開される可能性があります。

[Twitch 公式の配信仕様](https://dev.twitch.tv/docs/video-broadcast/) ・ [チャット認証仕様](https://dev.twitch.tv/docs/chat/irc/)

## 直接配信

1. 配信先が発行したサーバー URL を config.yaml の stream.url に入力します。可能なら RTMPS を選びます。アプリが末尾にスラッシュとキーを加えるため、URL にキーを含めないでください。
2. ユーザー環境変数 AITUBER_STREAM_KEY にストリームキーを設定し、stream.key は空欄にします。手元の config.yaml の key に直接入力した値がある場合はそちらが優先されます。配信先を変えるときは URL とキーをセットで変更します。

~~~yaml
stream:
  url: "rtmps://配信サービスが発行した送信先"
  key: ""
~~~

3. アプリを再起動し、パネルの「配信」で送信先を確認します。最初は「録画」で映像・音声・字幕の同期を確認してください。配信先の推奨値に合わせて解像度、ビットレート、キーフレーム間隔を調整します。
4. 公開の準備ができたら「配信開始」を押し、確認表示に従います。配信先の管理画面でも開始状態を確認します。終了時はアプリと配信先の両方で停止を確認してください。

その他のサービスでも、外部エンコーダ用の RTMP または RTMPS の URL とキーが提供されていれば、直接配信を試せます。個別の対応保証はありません。専用チャット連携は上記3サービスのみです。

## 秘密情報の扱い

API キーはデータ取得用、ストリームキーは映像送信用です。いずれもチャット欄や公開リポジトリに貼らないでください。config.yaml、OBS 用 URL、ログ、data フォルダは共有しません。漏えいした場合は発行元で対象のキーを無効化して再発行してください。

[Google の API キー管理ガイド](https://cloud.google.com/docs/authentication/api-keys-best-practices?hl=ja)
