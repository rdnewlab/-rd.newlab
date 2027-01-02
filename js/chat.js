/* ═══════════════════════════════════════════════════════════════
   CHAT.JS — Khung trò chuyện với trợ lý AI (Streaming Worker + Apps Script dự phòng)
   • Mở bằng nút 💬 trong cụm nút nổi.
   • Lưu lịch sử NGAY TRONG MÁY khách (localStorage) — KHÔNG thu thập tên/SĐT.
   • [NÂNG CẤP 31/12/2026] Hiển thị **in đậm** + biến link Zalo / Dùng thử / Video
     thành nút bấm được (100% chống XSS), thêm nút gợi ý nhanh, hỗ trợ Streaming.
   • Mọi lỗi nuốt lặng lẽ: hỏng thì mời khách nhắn Zalo, web không vỡ.
   ═══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var KHOA_LS = 'rdnl_chat_v1';
  var TRAN_TIN = 40;                 // giữ tối đa 40 tin gần nhất trong máy khách
  var khung, than, oNhap, formNhap, luuY, tenBot;
  var lichSu = [];                   // [{vaiTro:'nguoi'|'bot', chu:'...'}]
  var capChuaGui = [];               // các cặp {hoi, dap} mới chưa gửi tổng hợp email
  var henGuiMail = null;             // hẹn giờ 90s tự gửi nếu khách quên đóng khung chat
  var daChao = false, dangGui = false;

  var GOI_Y_NHANH = [
    'Tư vấn phần mềm cho nhà máy',
    'Cho mình link các bản dùng thử',
    'Đặt viết phần mềm theo yêu cầu',
    'Tư vấn phần mềm quản lý gia đình'
  ];

  function $(id) { return document.getElementById(id); }
  function cd() { try { return (DU_LIEU && DU_LIEU.caiDat) || {}; } catch (e) { return {}; } }

  /* ---------- lịch sử trong máy khách ---------- */
  function docLS() {
    try { var t = localStorage.getItem(KHOA_LS); return t ? JSON.parse(t) : []; } catch (e) { return []; }
  }
  function luuLS() {
    try { localStorage.setItem(KHOA_LS, JSON.stringify(lichSu.slice(-TRAN_TIN))); } catch (e) {}
  }

  /* Chuẩn hoá gạch đầu dòng, giữ **in đậm** để veNoiDungBot dựng HTML an toàn. */
  function lamSach(s) {
    s = String(s || '');
    s = s.replace(/^[ \t]*[\*\-]\s+/gm, '• ');
    s = s.replace(/^#{1,6}\s+/gm, '');
    return s.trim();
  }

  function thoatHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* Dựng nội dung tin nhắn bot: 100% thoát HTML trước chống XSS, sau đó mới biến
     **chữ đậm** thành <strong> và link [nhãn](https://...) hoặc https://... thành nút bấm thân thiện. */
  function taoNutLink(u, nhanGoiY) {
    var nhan = '', loai = 'chat-link-inline';
    if (/zalo\.me\//i.test(u)) {
      nhan = '💬 Nhắn Zalo ngay'; loai = 'chat-link-btn chat-link-btn--zalo';
    } else if (/youtu\.be\/|youtube\.com\//i.test(u)) {
      nhan = nhanGoiY ? ('▶ ' + nhanGoiY) : '▶ Xem video hướng dẫn'; loai = 'chat-link-btn chat-link-btn--yt';
    } else if (/rdnewlab-[a-z0-9-]+\.web\.app/i.test(u)) {
      nhan = nhanGoiY ? ('🚀 ' + nhanGoiY) : '🚀 Mở bản dùng thử'; loai = 'chat-link-btn chat-link-btn--app';
    } else if (/drive\.google\.com/i.test(u)) {
      nhan = nhanGoiY ? ('📂 ' + nhanGoiY) : '📂 Mở tài liệu / tải về'; loai = 'chat-link-btn';
    } else {
      nhan = nhanGoiY || u.replace(/^https?:\/\//i, '').replace(/\/$/, '');
      if (nhan.length > 42) nhan = nhan.slice(0, 40) + '…';
    }
    return '<a href="' + u + '" target="_blank" rel="noopener noreferrer" class="' + loai + '">' + nhan + '</a>';
  }

  function dinhDangBotHtml(chu) {
    var s = thoatHtml(lamSach(chu));
    // 1) In đậm **...**
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    // Bỏ dấu * lẻ còn sót nếu có
    s = s.replace(/\*/g, '');
    // 2) Link dạng Markdown [nhãn](https://...) → giữ chỗ tạm trước khi quét URL trần
    var datCho = [];
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s<>"')]+)\)/g, function (_, nhan, url) {
      var u = url.replace(/[.,;:!?)]+$/, '');
      var idx = datCho.length;
      datCho.push(taoNutLink(u, nhan.trim()));
      return '@@LINK_' + idx + '@@';
    });
    // 3) Biến link trần https://... thành nút bấm hoặc link gọn mở tab mới
    s = s.replace(/(https?:\/\/[^\s<>"')\].,;!?]+(?:[.,;!?][^\s<>"')\].,;!?]+)*)/g, function (url) {
      var u = url.replace(/[.,;:!?)]+$/, '');
      var duoi = url.slice(u.length);
      return taoNutLink(u, '') + duoi;
    });
    // 4) Trả lại các link Markdown đã chuyển thành nút bấm
    s = s.replace(/@@LINK_(\d+)@@/g, function (_, i) { return datCho[Number(i)] || ''; });
    return s;
  }

  /* ---------- vẽ một dòng tin ---------- */
  function themTin(vaiTro, chu, dangCho) {
    var d = document.createElement('div');
    d.className = 'chat-tin chat-tin--' + (vaiTro === 'nguoi' ? 'nguoi' : 'bot') + (dangCho ? ' chat-tin--cho' : '');
    if (dangCho) {
      // "đang gõ" — ba chấm nhún cho cảm giác bot đang soạn
      d.innerHTML = '<span class="chat-cham"></span><span class="chat-cham"></span><span class="chat-cham"></span>';
    } else if (vaiTro === 'bot') {
      d.innerHTML = dinhDangBotHtml(chu);
    } else {
      d.textContent = chu;   // tin của khách luôn textContent = an toàn tuyệt đối
    }
    than.appendChild(d);
    than.scrollTop = than.scrollHeight;
    return d;
  }

  /* Dải nút gợi ý nhanh khi khách vừa mở chat (1 chạm gửi ngay). */
  function xoaGoiY() {
    var g = than && than.querySelector('.chat-goi-y');
    if (g) g.remove();
  }
  function themGoiY() {
    xoaGoiY();
    var hop = document.createElement('div');
    hop.className = 'chat-goi-y';
    GOI_Y_NHANH.forEach(function (cau) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'chat-chip';
      b.textContent = cau;
      b.addEventListener('click', function () { gui(cau); });
      hop.appendChild(b);
    });
    than.appendChild(hop);
    than.scrollTop = than.scrollHeight;
  }

  /* Dựng khung nguồn trích dẫn thật từ Tìm Web (CRAG) — chỉ nhận link https:// an toàn. */
  function dinhDangNguonHtml(sources) {
    if (!Array.isArray(sources) || !sources.length) return '';
    var items = [];
    for (var i = 0; i < sources.length && items.length < 4; i++) {
      var s = sources[i];
      if (!s || !/^https?:\/\//i.test(String(s.url || ''))) continue;
      var u = thoatHtml(String(s.url).trim());
      var t = thoatHtml(String(s.title || s.url).trim().slice(0, 56));
      items.push('<a href="' + u + '" target="_blank" rel="noopener noreferrer" class="chat-src-link">🌐 ' + t + '</a>');
    }
    if (!items.length) return '';
    return '<div class="chat-sources"><span class="chat-sources__t">Nguồn tham khảo đối chiếu:</span>' + items.join('') + '</div>';
  }

  /* Đổi bong bóng "đang gõ" thành câu trả lời thật (gõ dần khi không stream; hiển thị ngay nếu đã stream). */
  function datTraLoi(el, chu, daStream, sources) {
    el.classList.remove('chat-tin--cho');
    var duoiNguon = dinhDangNguonHtml(sources);
    if (daStream) {
      el.innerHTML = dinhDangBotHtml(chu) + duoiNguon;
      than.scrollTop = than.scrollHeight;
      return;
    }
    el.innerHTML = '';
    var full = lamSach(chu), i = 0;
    // Gõ xong trong ~0,35 giây bất kể câu dài ngắn, xong thì áp định dạng nút bấm + in đậm
    var buoc = Math.max(1, Math.ceil(full.length / 24));
    (function go() {
      i = Math.min(full.length, i + buoc);
      if (i < full.length) {
        el.textContent = full.slice(0, i).replace(/\*\*/g, '');
        than.scrollTop = than.scrollHeight;
        setTimeout(go, 14);
      } else {
        el.innerHTML = dinhDangBotHtml(chu) + duoiNguon;
        than.scrollTop = than.scrollHeight;
      }
    })();
  }

  /* ---------- mở / đóng ---------- */
  function chao() {
    if (daChao) return;
    daChao = true;
    var c = cd();
    tenBot.textContent = 'Trợ lý ' + (typeof locHtml === 'function' ? locHtml(c.hieuChu || 'rd.newlab') : 'rd.newlab');
    luuY.textContent = c.botLuuY || 'Câu trả lời do AI tạo, có thể chưa chính xác — chi tiết vui lòng nhắn Zalo.';
    lichSu = docLS();
    if (lichSu.length) {
      than.innerHTML = '';
      lichSu.forEach(function (t) { themTin(t.vaiTro, t.chu); });
    } else {
      themTin('bot', c.botLoiChao || 'Chào anh/chị 👋 Mình có thể giúp gì về phần mềm hoặc quy trình nhà máy ạ?');
      themGoiY();
    }
  }
  /* ĐÁNH THỨC MÁY CHỦ khi khách vừa mở khung chat (mỗi lần tải trang chỉ 1 lần). */
  var daDanhThuc = false;
  function danhThuc() {
    if (daDanhThuc) return;
    daDanhThuc = true;
    try {
      if (CONFIG.AI_WORKER_URL) {
        fetch(String(CONFIG.AI_WORKER_URL).replace(/\/chat\/?$/, '/health')).catch(function () {});
      }
      if (!CONFIG.URL_FORM) return;
      var f = new URLSearchParams(); f.append('action', 'khoi');
      fetch(CONFIG.URL_FORM, { method: 'POST', body: f }).catch(function () {});
    } catch (e) {}
  }
  function moChat() {
    danhThuc();
    chao();
    khung.classList.remove('an');
    document.body.classList.add('chat-mo');
    setTimeout(function () { try { oNhap.focus(); } catch (e) {} }, 60);
  }
  /* [GIA CỐ 02/01/2027] Tự động gửi tổng hợp các cặp Hỏi–Đáp MỚI về máy chủ (đóng khung gửi Email + lưu NhatKyChat)
     • Đóng khung chat (✕/Esc) hoặc tự gửi sau 90 giây rảnh → ưu tiên fetch(keepalive) (chịu được cuộc chat dài, ổn định 100%).
     • Tắt tab / ẩn app trên điện thoại (pagehide/visibilitychange) → ưu tiên sendBeacon (không bị trình duyệt cắt). */
  function guiTongHopChat(uuTienBeacon) {
    if (henGuiMail) { clearTimeout(henGuiMail); henGuiMail = null; }
    if (!capChuaGui.length) return;
    if (typeof CONFIG === 'undefined' || !CONFIG.URL_FORM) return;
    var goi = capChuaGui.splice(0, capChuaGui.length);
    try {
      var f = new URLSearchParams();
      f.append('action', 'mailchat');
      f.append('ds', JSON.stringify(goi));
      f.append('nguon', location.hostname || 'rdnewlab.web.app');
      f.append('thietBi', window.matchMedia('(max-width: 760px)').matches ? 'dien-thoai' : 'may-tinh');
      try { f.append('khach', ThongKe.maKhach()); } catch (e) {}
      if (uuTienBeacon && navigator.sendBeacon) {
        var blob = new Blob([f.toString()], { type: 'application/x-www-form-urlencoded;charset=UTF-8' });
        if (navigator.sendBeacon(CONFIG.URL_FORM, blob)) return;
      }
      fetch(CONFIG.URL_FORM, { method: 'POST', body: f, keepalive: true }).catch(function () {});
    } catch (e) {}
  }

  function datHenGuiMail() {
    if (henGuiMail) clearTimeout(henGuiMail);
    henGuiMail = setTimeout(function () { guiTongHopChat(false); }, 90000);
  }

  function dongChat() {
    khung.classList.add('an');
    document.body.classList.remove('chat-mo');
    guiTongHopChat(false);
  }

  /* ---------- gửi câu hỏi ---------- */
  function tuDongCao() { oNhap.style.height = 'auto'; oNhap.style.height = Math.min(oNhap.scrollHeight, 120) + 'px'; }

  async function gui(hoi) {
    if (dangGui) return;
    hoi = String(hoi || '').trim();
    if (!hoi) return;

    dangGui = true;
    xoaGoiY();
    themTin('nguoi', hoi);
    lichSu.push({ vaiTro: 'nguoi', chu: hoi });
    luuLS();
    // [SỬA 31/12/2026] Cắt phiên gõ tiếng Việt (IME/Telex trên macOS) trước khi xoá ô nhập → không bao giờ sót từ cuối ("bạn")
    try { oNhap.blur(); } catch (e) {}
    oNhap.value = ''; tuDongCao();
    setTimeout(function () {
      oNhap.value = ''; tuDongCao();
      try { oNhap.focus(); } catch (e) {}
    }, 20);

    var cho = themTin('bot', '…', true);
    var daNhanChu = false;
    var nhacCho = setTimeout(function () {
      if (daNhanChu || !cho.classList.contains('chat-tin--cho')) return;
      var g = document.createElement('span'); g.className = 'chat-cho-chu';
      g.textContent = ' Mình đang tra tài liệu, chờ chút nhé…';
      cho.appendChild(g); than.scrollTop = than.scrollHeight;
    }, 6000);

    try {
      var goiHam = (typeof guiChatStream === 'function') ? guiChatStream : guiChat;
      var kq = await goiHam(hoi, lichSu, function (chuDangChay) {
        daNhanChu = true;
        clearTimeout(nhacCho);
        cho.classList.remove('chat-tin--cho');
        cho.innerHTML = dinhDangBotHtml(chuDangChay);
        than.scrollTop = than.scrollHeight;
      });
      clearTimeout(nhacCho);
      var traLoi = (kq && (kq.traLoi || kq.message)) ||
        'Xin lỗi, mình chưa trả lời được lúc này. Anh/chị nhắn Zalo giúp mình nhé.';
      datTraLoi(cho, traLoi, !!(kq && kq.daStream), kq && kq.sources);
      lichSu.push({ vaiTro: 'bot', chu: traLoi });
      capChuaGui.push({ hoi: hoi, dap: traLoi });
      datHenGuiMail();
      luuLS();
    } catch (e) {
      clearTimeout(nhacCho);
      datTraLoi(cho, 'Mình đang bận một chút. Anh/chị vui lòng nhắn Zalo để được trả lời nhanh nhé.', false);
    } finally {
      dangGui = false;
      than.scrollTop = than.scrollHeight;
    }
  }

  /* ---------- gắn sự kiện (một lần) ---------- */
  function gan() {
    khung = $('khung-chat'); than = $('chat-than'); oNhap = $('chat-o');
    formNhap = $('chat-form'); luuY = $('chat-luuy'); tenBot = $('chat-ten');
    if (!khung || !than) return;

    document.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('.mo-chat')) { e.preventDefault(); moChat(); }
    });
    document.addEventListener('pointerover', function (e) {
      if (e.target.closest && e.target.closest('.mo-chat')) danhThuc();
    }, { passive: true });
    $('chat-dong').addEventListener('click', dongChat);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !khung.classList.contains('an')) dongChat();
    });
    // Khách tắt tab / chuyển sang app khác trên điện thoại → tự gửi tổng hợp chat mới bằng sendBeacon
    window.addEventListener('pagehide', function () { guiTongHopChat(true); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') guiTongHopChat(true);
    });

    formNhap.addEventListener('submit', function (e) { e.preventDefault(); gui(oNhap.value); });
    oNhap.addEventListener('input', tuDongCao);
    oNhap.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (e.isComposing || e.keyCode === 229) {
          setTimeout(function () { gui(oNhap.value); }, 0);
        } else {
          gui(oNhap.value);
        }
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', gan);
  else gan();
})();
