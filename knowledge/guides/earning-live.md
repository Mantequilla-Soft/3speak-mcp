<!-- verified against 3speak.tv 2.0.244 -->

## How do I go live?
keywords: livestream, go live, stream, broadcast, start a stream, stream studio, webcam, who can stream, can everyone stream, test group, beta, livestream access
category: live
Live streaming is open to everyone with a Hive account (it is no longer limited to a test group); you just need to be logged in. Desktop: click **Create** in the top bar, open **Streams** and pick **Go live!**, or open the **Live** tab in the top bar and press **Go live**. Mobile: tap the red **+** in the middle of the bottom bar, then **Streams** → **Go live!**. A short form walks you through **Basics** (title, thumbnail, who can find it), **Details**, **Boosts & sharing** and **Go live**. On desktop the last button is **Open Stream Studio**; once the studio is open, press **Start stream** to actually go on air. Direct link: https://3speak.tv/openpods?create=1&mode=standalone

## What is the difference between streaming from a phone and from a computer?
keywords: phone stream, mobile live, vertical stream, desktop studio, scenes, screen share
category: live
On a phone, going live gives you a simple vertical stream from your camera: tap **Start** on the right-hand button rail and you are broadcasting. The rail also has **Camera** (pick a lens and zoom), **Flip**, **Audio**, **Chat**, **Polls**, **Guests**, **Share** and a rotate option to stream sideways. On a computer you get the full **Stream Studio**: scenes, screen shares, extra cameras, overlays (lower thirds, ticker, countdown, be right back screen) and **Add source**. Streaming does not work inside some apps' built-in browsers; open 3Speak in your normal browser instead.

## How long can I stream, and how often?
keywords: stream limit, time limit, 30 minutes, 4 hours, daily limit, one stream per day, watermark
category: live
Free streams can run for 30 minutes, at most medium quality, with a small 3Speak watermark, and free accounts can start one stream per day. With 3Speak Pro streams can run up to 4 hours, in high quality, with no watermark and no daily limit. If you hit the daily limit, the setup form tells you when you can go live again. You can also buy **Stream 30 more minutes today** in the points shop.

## Can I stream from OBS? Where is my stream key?
keywords: obs, stream key, rtmp, whip, server url, bearer token, stream secret, encoder
category: live
Streaming from OBS is a 3Speak Pro feature; without Pro you go live from the browser studio. 3Speak uses WHIP, not a classic RTMP stream key. Open the Stream Studio (https://3speak.tv/openpods) and switch to the **Templates** tab: create a **New template**, then use **Copy server URL** and **Reveal** your stream secret. In OBS 30 or newer go to Settings → Stream, set Service to **WHIP**, paste the server URL as **Server** and your stream secret as **Bearer Token**, then click **Start Streaming**. Keep the stream secret private; **Reset secret** makes a new one if it leaks.

## Can I see my live chat inside OBS?
keywords: obs chat dock, chat url, browser dock, obs overlay
category: live
Yes. In the Stream Studio's **Templates** tab, under **Your chat in OBS**, click **Copy chat URL**. In OBS open the **Docks** menu, choose **Custom Browser Docks**, give it a name, paste the URL and click **Apply**. The dock also lets you run polls, predictions, raids and boost settings. Keep the link private; **Reset link** makes a new one.

## Can I restream to YouTube, Twitch or other platforms?
keywords: restream, multistream, youtube, twitch, kick, rtmp out, simulcast
category: live
Yes, with 3Speak Pro. In the Stream Studio use the **Restream** button (on a phone it is on the right-hand rail). You can send your stream to YouTube, Twitch, Kick, Restream.io or any service that gives you a server URL and a stream key.

## Can I bring a guest into my stream?
keywords: guest, co-host, invite, bring on, stage, collab, join stream
category: live
Guests can join a stream that the host runs from a phone in upright (vertical) mode. A viewer on a phone taps **Join** (✋) next to the stream to ask the host. The host taps **Guests** on the studio's right-hand rail to see **Requests to join**, then **Bring on** or **Decline**. The guest taps **Leave** to go off camera. The desktop studio has no guest list, so for talks with several people use a Group Chat (OpenPods) room instead.

## How do I moderate my live chat?
keywords: chat moderation, ban, kick, remove viewer, delete message, moderator, spam in chat
category: live
As the host, tap or click a viewer's name on one of their chat messages. A small panel opens with **Delete this message**, **Make moderator**, **Remove from this stream** (they can rejoin with the link) and **Ban from this room** (tap twice to confirm; blocks them for the rest of the session). Moderators you appoint can remove and ban viewers too. Viewers can report a whole stream with the **Report** button on the watch page.

## How do I end my stream, and what happens to the recording?
keywords: end stream, stop stream, finish live, replay, vod, recording
category: live
Desktop: press **End stream** in the studio. Phone: tap **End** on the right-hand rail. You can also **Pause** and **Resume** without ending. If you turned on **Replace the stream with a video when it ends** in the setup form, the recording becomes the video on your stream's announcement post, so the same link plays the replay. Free accounts get up to 30 minutes recorded; Pro records the whole stream. Replays show a small VOD badge and keep the chat in a **Live chat replay** tab.

## How do I announce my stream on Hive and earn from it?
keywords: announce stream, stream post, hive post, stream rewards, stream beneficiaries
category: live
In the stream setup form, leave **Share this stream on Hive and 3Speak** switched on. When you start the stream, 3Speak publishes a Hive post for it, so the stream can collect votes like a video. You can choose the community, **Rewards** (**Default 50/50**, **Power up 100%** or **Decline payout**) and **Beneficiaries**. Without Pro, 10% goes to @threespeakfund and cannot be removed. Announcing needs you to allow 3Speak to post for you; if that is missing the form offers **Allow 3Speak to post**.

## How do viewers make clips of a live stream?
keywords: clip, live clip, last 30 seconds, stream clips, highlights, post as short
category: live
While watching, press **Clip** on the stream to save the last 30 seconds. If the host has Pro, the clip is ready right away; otherwise it is ready once the stream ends. Find all your clips at **Your stream clips** (https://3speak.tv/clips), where you can **Post as Short**, **Download** or **Delete** them. Clips are kept for 2 days. A Short posted from someone else's stream gives the host a share of its rewards; a host posting a viewer's clip gives the clipper a share.

## How do I boost a live stream or a video?
keywords: boost, boostagram, super chat, donate in stream, boost goal, stream donation
category: live
On a live stream, press **Boost** (Send a boost) on the watch page, pick an amount in HIVE, HBD or points, add a message and press **Send Boost**. Boosts above the stream's minimum show on screen and count toward the host's boost goal; points boosts give the streamer no money. On regular videos, Shorts and audio, use the **Boost** button on the post's boost wall to send HIVE, HBD or Lightning with a message. Streamers can switch boosts on or off and set a minimum and a **Boost goal** in the setup form or the studio's **Boosts** panel.

## What are OpenPods and how do I join one?
keywords: openpods, audio room, group chat, live room, listen, join room, spaces
category: live
OpenPods are live rooms where people talk together, like a group call that others can listen to. To find one, open the **Live** tab (desktop: top bar; mobile: tap **You** in the bottom bar, then **Community** → **Live**) and switch to **OpenPods**; tap **Listen** on a room. Anyone can listen as a guest. To speak, sign in with Hive and use **Raise hand**; the host can then invite you to speak. Use **Leave** to exit.

## How do I host an OpenPods room?
keywords: host openpods, start room, group chat, podcast live, record podcast, invite to speak
category: live
Desktop: **Create** → **Streams** → **Group Chat**. Mobile: the **+** button → **Streams** → **Group Chat**. Fill in the title and who can find it, then press **Start Session**. As host, open a participant's options (⋮) to **Invite to speak**, **Move to audience**, **Kick** or **Ban from room**. Hosts can press **Record as podcast** to record the talk with chapters and publish it as an audio episode. When you are done, choose **Leave** or **End for everyone**. Hosting needs a Hive login; if you see **Enable hosting and speaking**, 3Speak still needs posting permission on your account.

## Where is my wallet and what does it show?
keywords: wallet, balance, hive, hbd, hive power, savings, total balance, funds
category: account
Desktop: click your avatar (top right) and choose the **Wallet** tile. Mobile: tap **You** in the bottom bar, then **Wallet**. Direct link: https://3speak.tv/wallet. At the top you see your **Total balance**, then your coins: **HIVE**, **HBD**, **Hive Power** and **HBD savings**, plus your **Channel points** card. The side shows **Earnings, 30 days**, **Resource credits** and, if you use it, **Share earnings**. Below that is your **Activity** list with filters for **Rewards**, **Received**, **Sent** and **Points**.

## How do I send HIVE or HBD to someone?
keywords: send, transfer, pay someone, send hive, send hbd, memo, receive, qr code
category: account
Open your **Wallet** and press **Send**, or the small send icon next to HIVE or HBD. Enter the amount, the **Recipient Username** and an optional **Memo**, then press **Confirm Transfer**. Transfers need your active key, so your Hive wallet asks you to approve. You can also **Scan a QR code** to fill in the account. To get paid, press **Receive** to show a QR code with your account name, optionally with an amount.

## How do I power up, power down, use savings or delegate?
keywords: power up, power down, savings, interest, convert, delegate, stake, unstake
category: account
Open your **Wallet**; under your balances are the buttons **Power up**, **Power down**, **Savings**, **Convert** and **Delegate**. Power up turns HIVE into Hive Power, which gives your votes weight. Power down returns it as HIVE in 13 weekly payments. **Savings** has **Deposit** and **Withdraw**: HBD in savings earns interest, and taking money out takes 3 days. Delegating lends Hive Power to another account; it comes back 5 days after you remove it. All of these need your active key. Running power downs and withdrawals show under **In progress**, where you can stop or cancel them.

## How do I claim my rewards?
keywords: claim rewards, unclaimed, pending rewards, collect payout, redeem
category: account
Open your **Wallet**. When rewards are waiting, a bar at the top says how much is **ready to claim**. Press **Claim** to move them into your balances. Claimed rewards then show in **Activity** under **Rewards**.

## How do creators earn money on 3Speak?
keywords: creator earnings, post rewards, payout, 7 days, monetization, how much do I earn, hbd hive power
category: tips
When people upvote your video, Short, audio or stream post, it collects rewards. They are paid once, about 7 days after you publish, by default half in HBD and half in Hive Power; you can pick **Power up 100%** or **Decline payout** under **Rewards** when you publish. Then you claim them in your **Wallet**. Creators also get a share of ads shown on their videos (turn ads on or off in **Settings** → **Ads & rewards**), tips, boosts and Share & earn reach. Remixes and clips of your videos give you a share of their rewards.

## What are beneficiaries and why does 3Speak take a cut?
keywords: beneficiaries, reward split, fee, threespeakfund, encoder, platform fee, collaborator
category: upload
Beneficiaries are accounts that get a percentage of a post's rewards. Without 3Speak Pro, 10% goes to @threespeakfund and 1% to the video encoder on video uploads; these are locked. You can add more beneficiaries, such as co-creators or editors, under **Beneficiaries** when you publish (Hive allows up to 8). The review step shows all beneficiaries before you post. 3Speak Pro removes the platform and encoder shares.

## Where do I see tips I have received?
keywords: supporters, tips received, who tipped me, tip history, lightning tips
category: tips
Open your profile and go to the **Supporters** tab. It lists tips you received and gave, with the video, amount and message, and you can hide tips you do not want shown. HIVE and HBD tips also appear in your **Wallet** under **Activity** → **Received**. Lightning tips that go to your own Lightning address do not show under Supporters.

## How do I tip a creator?
keywords: tip, donate, support creator, lightning, sats, monthly tip, tip with points
category: tips
Desktop: on the watch page press **Tip** in the row of buttons under the video, or the **Support @name** button under the list of voters. Mobile: open **More** under the video and tap **Tip**. Creator profiles, Shorts and the audio player bar have a Tip button too. Pick **HIVE / HBD**, **Lightning** or **Points**, enter the amount and an optional memo, then press **Send Tip**. Lightning tips work without a Hive account. For HIVE/HBD you can choose **Monthly** so Hive sends the tip every 30 days until you **Stop** it; **More ways** lists the creator's Ko-fi, Patreon or similar pages.

## How do I receive Lightning tips in my own wallet?
keywords: lightning address, sats, v4v, receive lightning, tip settings
category: settings
By default Lightning tips to you arrive on Hive as HIVE through v4v.app, with nothing to set up. To get them straight in your own Lightning wallet, open **Settings** → **Connections** and enter **Your Lightning address** under **Lightning tips**. The address is saved on your public Hive profile. You can switch back with **Use v4v.app again**. In the same tab you can add your Ko-fi, Patreon, PayPal and similar pages so they show in your tip window.

## Can viewers earn by watching? (Viewer rewards)
keywords: viewer rewards, earn while watching, watch to earn, listen to earn, ad revenue share
category: settings
Yes. Open **Settings** (desktop: avatar menu → **Settings** tile; mobile: **You** → **Settings**) and go to **Ads & rewards**. Turn on **Viewer rewards** under **Earn while you watch and listen** to get a share of ad revenue for what you watch, paid in HBD or HIVE. **Count my listening too** adds audio and podcasts. Turning it off deletes your watch data. You need your own Hive account to be paid.

## How does Share & earn work?
keywords: share and earn, share bounty, earn hbd sharing, referral link, share pool
category: sharing
Some videos have an HBD pool that pays people for bringing real viewers. Open **Share & earn** (https://3speak.tv/share-earn; also in the account menu under **Community**), pick a video and press **Copy my link**, then post the link anywhere. Views of 30 seconds or more from your link count, and the pool is split by views when it ends. On a watch page with a pool, the share button reads **Share & earn**. Your results show under **Your share earnings** on that page and as **Share earnings** in your wallet. You must be signed in so the views count for you.

## How do I fund Share & earn on a video?
keywords: fund sharing, add to pool, put hbd on video, promote with sharing
category: sharing
On the watch page open **More** and choose **Share & earn** (it reads **Add to the pool** if a pool is already running). The window is titled **Fund sharing**. Enter an amount in HBD (at least 1 HBD) and press **Fund with … HBD**; you sign one HBD transfer in your wallet. A pool runs for 7 days, 3Speak keeps 10% of what is paid out, and HBD nobody earns goes back to the funders. Creators can stop others from funding pools on their videos in Settings with **Let others fund Share & earn on my videos**, and can **End this pool** from the video's Share & earn sheet.

## What are 3Speak Points and how do I earn them?
keywords: points, 3sp, channel points, earn points, points balance, quests, streak
category: account
3Speak Points are rewards for using the site. You earn them by watching and listening, signing in daily and keeping a streak, publishing videos and Shorts, chatting and streaming, voting in stream polls, tagging videos, weekly quests and more. Your balance shows as **Points** in the account menu and on the **Channel points** card in your **Wallet**. Open that card and switch to **Earn** to see every way and its rate. Watching and listening only count with **Viewer rewards** turned on in Settings. Points expire if you are inactive for a long time; the card shows the date they are kept until.

## What can I buy in the points shop?
keywords: points shop, spend points, day of pro, name colour, avatar frame, badge, streak freeze, spotlight
category: account
Open your **Wallet**, then the shop icon (**Points shop**) on the **Channel points** card. Tabs: **Pro** (a day of 3Speak Pro, for you or as a gift), **Style** (name colours, badges and avatar frames, with **Try it on**), **Creator** (one more publish today, longer audio upload, 30 more stream minutes), **Streaks** (freeze a missed sign-in or Story day), **Spotlight** (bid for next week's home spotlight) and **Requests** (ask a creator for a video). You can also spend points to promote a video, boost a streamer, join predictions and highlight a chat message in live streams with **Use points**.

## How do I send points to someone?
keywords: send points, transfer points, give points, tip with points
category: account
Open your **Wallet** and press the send icon on the **Channel points** card (**Send points**). Enter the Hive account name and the number of points, then confirm. Points are sent through 3Speak, so no active key is needed. It can take up to a minute to arrive. You can also tip a creator in points by choosing **Points** in the tip window.

## What is the weekly challenge?
keywords: challenge, weekly challenge, shorts challenge, theme, contest, badges
category: shorts
Every week (Sunday to Saturday, UTC) has a Shorts theme. Open it from the account menu under **Community** → **Weekly challenge**, from the strip on Home, or at https://3speak.tv/challenge. To join, post a Short and turn on **Join this week's challenge** in its details. The team checks every entry before it shows on the challenge page. Approved entries earn points, and the approved entry with the most unique watch time wins extra points.

## How do memberships work?
keywords: memberships, join channel, members only, subscribe to creator, member perks, paid playlist
category: profile
Memberships let fans pay a creator a recurring price for perks such as members-only videos, a member badge, a name colour in chat and members-only chat. Fans use the **Join** button on a channel or video, pick a plan (monthly, every 3 or 6 months, or yearly) and pay in HBD or HIVE. Setting up memberships as a creator requires 3Speak Pro and is currently only open to a small test group, so most channels do not show a Join button yet. Members can **Cancel membership** at any time and unused prepaid time is refunded.

## What is 3Speak Pro and how do I get it?
keywords: pro, premium, subscription, 3speak pro, free trial, upgrade, perks
category: account
3Speak Pro removes ads and the 11% platform and encoder share on your posts, and ranks your videos higher. It adds 1080p encoding, unlimited daily publishing, audio longer than 20 minutes and the landscape video editor. For live streams you get up to 4 hours, OBS, restreaming, viewer clips, live captions and no watermark. To get it, open your **Wallet** and press **Pro** to jump to the Pro section, then pick a plan (**Monthly**, **Yearly** or a one-time 24-hour pass) or try it free once with **Try Pro free**. You can also buy a day of Pro with points in the points shop. Pro members show a Pro mark on their avatar.

## How do I promote my video?
keywords: promote, boost video, promoted, feature video, pay to promote, discover top
category: ads
On your video's watch page open **More** and choose **Promote**. Pick 1, 3 or 7 days and pay with HBD, HIVE or **Points**, then press **Promote for …**. A promoted video shows first in recommendations and in the Promoted row on Home. HBD and HIVE payments are a transfer signed with your active key. You need to be logged in with a Hive account.

## How do I advertise on 3Speak?
keywords: advertise, ads, book ad, ad campaign, sponsor, banner, ticker, pre-roll
category: ads
Open https://3speak.tv/advertise. Desktop: once you have registered a product, an **Advertise** button appears in the top bar; otherwise use the avatar menu → **Creator tools** → **Advertise**. Mobile: **You** → **Creator tools** → **Advertise**. The page has three tabs: **General** (formats and prices), **Enroll your ad** (register your product, add your ad, book a slot) and **My products** (**Book a spot**, **Active spots**, **Booking history**). Formats include video ads, player banners, Shorts spots, tickers, audio spots and pre-upload spots, priced per second per day. A person reviews every product and ad before it runs, and you pay in HBD or HIVE from a Hive account. The separate Ad Wizard is not open to the public yet.

## Where do I see my Voting Power and Resource Credits?
keywords: voting power, vp, resource credits, rc, low rc, out of rc, cannot post, mana
category: account
Desktop: click your avatar (top right); the account menu shows **Voting power** and **Resource credits** meters. Mobile: tap **You** in the bottom bar. Your **Wallet** also has a **Resource credits** card that says roughly how many posts you can make. Voting Power drops a little with each upvote and refills over about 5 days. Resource Credits pay for posting, commenting and voting and refill by themselves in about 5 days. If they are too low, the upload shows **Not enough Resource Credits** with an estimate of when you can post; wait, or get more Hive Power (power up or an RC delegation).

## What are Automations?
keywords: automations, workflow, auto post, automatic, cross post, discord
category: general
Automations let 3Speak do follow-up work when you publish, such as posting a snap or Short, commenting, upvoting, reblogging or telling your Discord. They are a 3Speak Pro feature in a closed test. Only invited accounts see **Automations** in the account menu under **Creator tools** (https://3speak.tv/automations). Everyone else sees that it is not available yet.

## How do I vote for Hive witnesses?
keywords: witness, witness vote, governance, proxy, inactive witness
category: account
Open the account menu (desktop: avatar; mobile: **You**) → **Community** → **Witness voting**, or go to https://3speak.tv/witnesses. Tabs: **Your votes**, **Inactive votes** and **Active witnesses**. Press **Vote** or **Remove vote** on a witness; you can vote for up to 30. **Remove … inactive votes** clears votes on witnesses that stopped working. Voting needs your Hive account and active key. If you follow a proxy, press **Stop using proxy** to vote yourself.
