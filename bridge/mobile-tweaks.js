/* mobile-tweaks.js —— 由 dsh-mobile-bridge 注入。移动端交互补丁（不碰产品状态）：
 *  1) ☰ 汉堡：常驻左轨隐藏后，用它打开抽屉式侧栏；
 *  2) 遮罩：点遮罩收回侧栏；
 *  3) 点会话：自动收回侧栏 + 抑制输入法自动聚焦；
 *  4) 「插件」药丸：三个插件 chip 竖排悬浮，不影响顶栏布局。
 * 注入的按钮/遮罩都挂在 document.body 上，不插进 React 管理的 DOM。
 */
(function () {
  /* 0) 最关键的一条：告诉客户端「这一页由本机 host 托管」。
   *    产品在 dsh-client-connection 里这样算是否本机：
   *      isLoopback = globalThis.__DSH_TRANSPORT__?.ownsHost === true || isLoopbackHostname(location.hostname)
   *    手机走的是局域网地址（192.168.x.x），于是 isLoopback=false →
   *    设置只存内存、不建「设置文档」通道 → 设置→模型 报 “settings are unavailable in this browser”。
   *    桥的请求本来就是从 127.0.0.1 转发出去的，所以补上 ownsHost 与实际一致；
   *    只补这一个字段，不动 fetch/openStream（保持走页面自带的 fetch）。 */
  if (!window.__DSH_TRANSPORT__) window.__DSH_TRANSPORT__ = { ownsHost: true };
  else if (window.__DSH_TRANSPORT__.ownsHost !== true) window.__DSH_TRANSPORT__.ownsHost = true;

  if (window.__dshMobileTweaks) return;
  window.__dshMobileTweaks = true;

  var CHIP_RE = /^(时间戳|记忆库|备份)/;
  var userTouchedEditor = false;

  /* ---------- 侧栏（抽屉） ----------
   * 0.3.0+ 产品自带 off-canvas 抽屉：默认隐藏（translateX(-100%) + inert + visibility:hidden），
   * 从左侧滑入，自带遮罩点击收回，打开会话/全局面板时自动收回。本层只做：
   * ① ☰ 按钮调用产品的收起按钮（[data-sidebar-toggle]）开合 —— 复用产品状态，不自己维护一份；
   * ② 产品没有自带遮罩时才创建我们的兜底遮罩；
   * ③ body.dshm-sidebar-open 类只用于隐藏插件药丸和隐藏 ☰（见 CSS）。 */
  function sidebarCol() { return document.querySelector('div[class*="_sidebarCol"]'); }
  function isDrawerOpen() { return document.body.classList.contains("dshm-sidebar-open"); }
  function sidebarToggleButton() {
    var col = sidebarCol();
    if (col) {
      /* 优先稳定 data 属性（0.3.0+ 的 [data-sidebar-toggle]，不随哈希类名变化），
       * 再退回类名子串（0.1.x/0.2.x 的 *_toggle）。 */
      var byData = col.querySelector("[data-sidebar-toggle]");
      if (byData) return byData;
      var byClass = col.querySelector('button[class*="_toggle"]');
      if (byClass) return byClass;
    }
    var all = [].slice.call(document.querySelectorAll("button"));
    for (var i = 0; i < all.length; i++) {
      var label = all[i].getAttribute("aria-label") || "";
      if (/打开侧边栏|收起侧边栏|打开导航|open sidebar|collapse sidebar/i.test(label)) return all[i];
    }
    return null;
  }
  function openDrawer() {
    var btn = sidebarToggleButton();
    if (btn) btn.click();
  }
  function closeDrawer() {
    if (!drawerExpanded()) return;
    var btn = sidebarToggleButton();
    if (btn) btn.click();
  }
  /** 抽屉是否处于展开态：靠产品自己的折叠按钮标签判断（收起时它的 aria-label 是「收起侧边栏」）。
   *  不能用侧栏实测宽度——收起态下 0.3.0 把列 translateX 移出屏幕、旧版被我们 display:none，
   *  实测宽度都不可靠，会形成死锁。 */
  function drawerExpanded() {
    var all = document.querySelectorAll("button[aria-label]");
    for (var i = 0; i < all.length; i++) {
      var label = all[i].getAttribute("aria-label") || "";
      if (/收起侧边栏|收起导航|Collapse sidebar/i.test(label)) return true;
    }
    return false;
  }
  /** 右侧面板（文件/预览）是否展开：直接看它那一列的宽度（关闭时产品把轨道设为 0）。
   *  注意不能用按钮 aria-label 判断——「打开/收起右侧边栏」两个按钮在 DOM 里始终并存。 */
  function rightbarExpanded() {
    var col = document.querySelector('div[class*="_rightbarCol"]');
    if (col && col.getBoundingClientRect().width > 40) return true;      // 宽屏：列宽有值
    var btns = document.querySelectorAll("button[aria-label]");
    for (var i = 0; i < btns.length; i++) {
      var label = btns[i].getAttribute("aria-label") || "";
      if (/收起右侧边栏|收起右侧|Collapse right/i.test(label)) {
        // 关闭态这个按钮是 visibility:hidden 的（实测），可见即展开
        var cs = getComputedStyle(btns[i]);
        if (cs.visibility !== "hidden" && btns[i].getBoundingClientRect().width > 0) return true;
      }
    }
    return false;
  }
  function markRightbar() {
    var open = rightbarExpanded();
    if (open === document.body.classList.contains("dshm-rightbar-open")) return;
    document.body.classList.toggle("dshm-rightbar-open", open);
    if (open && document.body.classList.contains("dshm-plugins-open")) {
      document.body.classList.remove("dshm-plugins-open");
      var pill0 = document.getElementById("dshm-plugin-toggle");
      if (pill0) pill0.classList.remove("dshm-open");
    }
  }

  function markSidebar() {
    var open = drawerExpanded();
    if (open !== isDrawerOpen()) document.body.classList.toggle("dshm-sidebar-open", open);
    /* 0.3.0+ 自带抽屉遮罩（[data-sidebar-mask]，常驻 DOM，展开时点击即收回）；
     * 产品没有自带遮罩时（0.1.x/0.2.x）才创建我们自己的，避免两层遮罩叠影。 */
    var hasNativeMask = !!document.querySelector("[data-sidebar-mask]");
    var scrim = document.getElementById("dshm-scrim");
    if (open && !hasNativeMask && !scrim) {
      scrim = document.createElement("div");
      scrim.id = "dshm-scrim";
      scrim.addEventListener("click", function (event) { event.stopPropagation(); closeDrawer(); });
      document.body.appendChild(scrim);
    } else if ((!open || hasNativeMask) && scrim) {
      scrim.remove();
    }
  }
  function ensureMenu() {
    var menu = document.getElementById("dshm-menu");
    if (!menu) {
      menu = document.createElement("button");
      menu.id = "dshm-menu";
      menu.type = "button";
      menu.setAttribute("aria-label", "打开侧边栏");
      menu.textContent = "\u2630";   /* ☰ */
      menu.addEventListener("click", function (event) {
        event.stopPropagation();
        if (isDrawerOpen()) closeDrawer(); else openDrawer();
      });
      document.body.appendChild(menu);
    }
    var row = document.querySelector('div[class*="_titleRow"]');
    var top = row ? row.getBoundingClientRect().top : 10;
    menu.style.display = drawerExpanded() ? "none" : "block";
    menu.style.top = Math.max(2, Math.round(top)) + "px";
    menu.style.left = "4px";
  }

  /* ---------- 插件面板 ----------
   * 哪些控件进「插件」面板：**动态归集，不认标签**。
   * 顶栏工具区（headerUtilities）里的每一个控件都算一枚芯片。插件是随时可能新增的第三方，
   * 一旦写死「时间戳/记忆库/备份」这种白名单，新插件的芯片就永远进不来（netmon 就是这么被漏掉的）。
   * 找不到工具区时（别的 DSH 版本）退回老的文字白名单，行为与以前一致。
   * ------------------------------------------------------------------ */
  function utilities() { return document.querySelector('div[class*="_headerUtilities"]'); }
  /**
   * 插件面板（点开芯片后浮出来的那块）就渲染在工具区**内部**，
   * 所以「工具区里的控件」既包含芯片、也包含面板自己的按钮（重新检测 / 关闭）。
   * 判据：祖先里只要有一个 position:fixed 的容器，就说明它在浮层面板里 —— 那不是芯片。
   * （芯片自己被我们改成 fixed 是在本函数之后，且只看祖先，不会误伤。）
   */
  function inFloatingPanel(node, util) {
    var p = node.parentElement;
    while (p && p !== util) {
      if (window.getComputedStyle(p).position === "fixed") return true;
      p = p.parentElement;
    }
    return false;
  }
  function tagChips() {
    var util = utilities();
    var keep = [];
    if (util) {
      var nodes = util.querySelectorAll('button, [role="button"], a[href]');
      for (var i = 0; i < nodes.length; i++) {
        var node = nodes[i];
        if (node.id && node.id.indexOf("dshm-") === 0) continue;   /* 我们自己贴上的不进面板 */
        /* 判定「是不是芯片」只看一件事：有没有可见文字。
           插件芯片都带文字（时间戳 开 / 网络 正常 / 记忆库 开 …），而产品自己的图标按钮
           （在文件资源管理器中打开工作目录 / 选择打开方式 / 更多操作）只有图标 + aria-label，
           把它们吞进「插件」面板既名不副实、又会让用户找不到产品功能。 */
        var label = (node.innerText || node.textContent || "").trim();
        if (!label) continue;
        if (inFloatingPanel(node, util)) continue;   /* 浮层面板里的按钮（重新检测/关闭…）保持原生 */

        node.setAttribute("data-dshm-chip", "1");
        keep.push(node);
      }
      /* 曾经标记过、现在已不在工具区里的：撤掉标记，别在面板里留孤儿 */
      var tagged = document.querySelectorAll("[data-dshm-chip]");
      for (var j = 0; j < tagged.length; j++) {
        if (keep.indexOf(tagged[j]) < 0) tagged[j].removeAttribute("data-dshm-chip");
      }
    } else {
      var bs = document.querySelectorAll("button");
      for (var k = 0; k < bs.length; k++) {
        if (CHIP_RE.test((bs[k].innerText || "").trim())) bs[k].setAttribute("data-dshm-chip", "1");
      }
    }
    /* 面板开着的时候有新芯片进来（插件晚一步渲染），立刻补位 */
    if (document.body && document.body.classList.contains("dshm-plugins-open")) layoutPanel();
  }
  function isPanelOpen() { return document.body.classList.contains("dshm-plugins-open"); }
  function layoutPanel() {
    var pill = document.getElementById("dshm-plugin-toggle");
    if (!pill) return;
    var chips = [].slice.call(document.querySelectorAll("[data-dshm-chip]"));
    var top = pill.getBoundingClientRect().bottom + 8;
    for (var i = 0; i < chips.length; i++) chips[i].style.setProperty("top", Math.round(top + i * 36) + "px", "important");
  }
  function setPanel(open) {
    if (!document.body) return;   /* 本脚本在 </head> 前执行，此时 body 还不存在 */
    document.body.classList.toggle("dshm-plugins-open", open);
    var pill = document.getElementById("dshm-plugin-toggle");
    if (pill) pill.classList.toggle("dshm-open", open);
    layoutPanel();
  }
  function ensurePill() {
    var util = utilities();
    var pill = document.getElementById("dshm-plugin-toggle");
    if (!util) { if (pill) pill.style.display = "none"; return; }
    if (!pill) {
      pill = document.createElement("button");
      pill.id = "dshm-plugin-toggle";
      pill.type = "button";
      pill.textContent = "插件";
      pill.addEventListener("click", function (event) { event.stopPropagation(); setPanel(!isPanelOpen()); });
      document.body.appendChild(pill);
    }
    // 药丸夹在「⋯」和「打开右侧边栏」之间（同一行，不换行）：
    // 定位到右侧边栏按钮左边；⋯ 由 CSS 的 margin-right 往左让出 56px。
    var corner = document.querySelector('div[class*="_headerCorner"]');
    var cornerRect = corner ? corner.getBoundingClientRect() : null;
    pill.style.display = "block";
    if (cornerRect) {
      pill.style.top = Math.max(2, Math.round(cornerRect.top + 1)) + "px";
      pill.style.right = Math.max(4, Math.round(window.innerWidth - cornerRect.left + 6)) + "px";
    } else {
      var anchor = util.getBoundingClientRect();
      pill.style.top = Math.max(2, Math.round(anchor.top)) + "px";
      pill.style.right = "8px";
    }
    if (isPanelOpen()) layoutPanel();
  }

  /* ---------- 一次只开一个插件面板 ----------
   * 芯片的点击是「开关式」：再点一下就会收起它自己的面板。所以想关掉上一个，
   * 只要在**它确实开着面板**时再点它一下 —— 完全不碰插件内部状态，任何插件都通用。
   * 两个要点：
   *   ① 只有「当前确实有浮层面板」的芯片才去点它，否则会把「时间戳」这种
   *      点一下就切开关的芯片误触（一点就把它关掉了）；
   *   ② 合成的那次点击会再次进本监听器，此时 target 就是 lastChip，直接放行即可，不会递归。
   * ------------------------------------------------------------------ */
  var lastChip = null;
  function chipScope(chip, util) {
    var item = chip;
    while (item && item.parentElement && item.parentElement !== util) item = item.parentElement;
    return item && item.parentElement === util ? item : chip.parentElement;
  }
  function chipPanel(chip, util) {
    var scope = chipScope(chip, util);
    if (!scope) return null;
    var nodes = scope.querySelectorAll("div, section, aside, form");
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el === chip || el.contains(chip)) continue;          /* 芯片自己不算 */
      var cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      if (cs.position !== "fixed" && cs.position !== "absolute") continue;
      var r = el.getBoundingClientRect();
      if (r.width >= 120 && r.height >= 60) return el;         /* 像块面板 */
    }
    return null;
  }
  function ownsPanel(chip, util) { return !!chipPanel(chip, util); }

  /**
   * 把插件面板收进手机视口。
   * 面板都是按桌面宽度设计的（实测「备份」那块 406px 宽，而屏幕才 400px），
   * 锚点又在顶栏右侧，于是整块从屏幕左边溢出去、文字被裁——看着就像"位置跑偏"。
   * 这里不动插件自己的定位，只用两招兜住：宽度超出就限宽，越界就整体平移回来。
   * 只在确实越界时写样式，避免每秒 tick 抖动。
   */
  function clampChipPanels() {
    var util = utilities();
    if (!util) return;
    var chips = util.querySelectorAll("[data-dshm-chip]");
    var vw = window.innerWidth;
    for (var i = 0; i < chips.length; i++) {
      var panel = chipPanel(chips[i], util);
      if (!panel) continue;
      var need = vw - 12;
      var r = panel.getBoundingClientRect();
      /* max-width 默认只管内容盒，而这块面板是 width:380px + 26px 内边距 —— 直接限宽反而更宽。
         所以先切成 border-box，再按整块宽度限制。 */
      if (r.width > need) {
        if (panel.style.boxSizing !== "border-box") panel.style.boxSizing = "border-box";
        if (panel.style.maxWidth !== need + "px") panel.style.maxWidth = need + "px";
      }
      /* 幂等：本函数被 MutationObserver 盯着，绝不能每次 tick 都写样式（会自激）。
         上一次的位移记在 data 属性里，反推「自然位置」再判断要不要改；值没变就一个字节都不写。 */
      var applied = panel.getAttribute("data-dshm-shift");
      var parts = (applied || "").split(",");
      var prev = applied === null ? 0 : (Number(parts[0]) || 0);
      var prevY = applied === null ? 0 : (Number(parts[1]) || 0);
      var left = r.left - prev;
      var right = r.right - prev;
      var dx = 0;
      if (left < 6) dx = Math.round(6 - left);
      else if (right > vw - 6) dx = Math.round((vw - 6) - right);
      /* 纵向同理：顶部被顶栏压住、或底部溢出屏幕时，整体挪回来 */
      var vh = window.innerHeight;
      var top = r.top - prevY;
      var bottom = r.bottom - prevY;
      var dy = 0;
      if (top < 6) dy = Math.round(6 - top);
      else if (bottom > vh - 6) dy = Math.round((vh - 6) - bottom);
      if (dx === prev && dy === prevY) continue;               /* 幂等：值没变不写 */
      if (dx === 0 && dy === 0) {
        panel.style.transform = "";
        panel.removeAttribute("data-dshm-shift");
      } else {
        panel.style.transform = "translate(" + dx + "px," + dy + "px)";
        panel.setAttribute("data-dshm-shift", dx + "," + dy);
      }
    }
  }
  document.addEventListener("click", function (event) {
    var target = event.target;
    var chip = target && target.closest ? target.closest("[data-dshm-chip]") : null;
    if (!chip) return;
    if (chip === lastChip) return;                             /* 合成点击 / 重复点击 */
    var util = utilities();
    if (lastChip && util && lastChip.isConnected && ownsPanel(lastChip, util)) {
      try { lastChip.click(); } catch (e) { /* 插件没实现开关就让用户自己关 */ }
    }
    lastChip = chip;
  }, true);

  /* ---------- 图片附件查看器：居中 + 手势缩放（每次打开都从 1× 开始） ----------
   * 产品的查看器是 position:fixed + inset:0，但 width:388px 配 content-box 再加 40px 内边距
   * = 468px，比手机视口还宽：图在那一列(388)里居中，于是相对屏幕偏右 34px、右边还被切掉。
   * 这里只做两件事——把浮层压回视口宽（border-box + 100vw），给图挂手势。
   * 缩放状态跟着「这一次打开」走：换元素或从关闭变打开都先归零，不继承上一次。
   * ------------------------------------------------------------------ */
  var ivBox = null, ivImg = null, ivScale = 1, ivX = 0, ivY = 0;
  var ivStartDist = 0, ivStartScale = 1, ivStartX = 0, ivStartY = 0, ivPanX = 0, ivPanY = 0;
  var ivWasOpen = false, ivLastTap = 0, ivMoved = false;

  /** 结构判定，不认哈希类名：铺满屏幕的 fixed 层 + 一张大图 + 至少一个按钮。 */
  function imageViewer() {
    var all = document.querySelectorAll("div, section");
    var vw = window.innerWidth, vh = window.innerHeight;
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var cs = window.getComputedStyle(el);
      if (cs.position !== "fixed" || cs.display === "none" || cs.visibility === "hidden") continue;
      var r = el.getBoundingClientRect();
      if (r.width < vw * 0.8 || r.height < vh * 0.8) continue;
      var img = el.querySelector("img");
      if (!img || img.naturalWidth < 300) continue;
      if (!el.querySelector("button")) continue;
      return { box: el, img: img };
    }
    return null;
  }
  function ivApply() {
    if (!ivImg) return;
    if (ivScale <= 1.001 && ivX === 0 && ivY === 0) { ivImg.style.transform = ""; return; }
    ivImg.style.transform = "translate(" + Math.round(ivX) + "px," + Math.round(ivY) + "px) scale(" + ivScale.toFixed(4) + ")";
  }
  function ivReset() { ivScale = 1; ivX = 0; ivY = 0; ivMoved = false; ivApply(); }
  function ivDist(t) {
    var dx = t[0].clientX - t[1].clientX, dy = t[0].clientY - t[1].clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }
  function ivOnStart(e) {
    if (e.touches.length === 2) {
      ivStartDist = ivDist(e.touches) || 1;
      ivStartScale = ivScale;
      ivMoved = false;
    } else if (e.touches.length === 1) {
      var now = Date.now();
      if (now - ivLastTap < 320) {                 /* 双击：1× ↔ 2.5× */
        ivScale = ivScale > 1.2 ? 1 : 2.5;
        if (ivScale === 1) { ivX = 0; ivY = 0; }
        ivApply();
        ivLastTap = 0;
        e.preventDefault();
        return;
      }
      ivLastTap = now;
      ivStartX = e.touches[0].clientX; ivStartY = e.touches[0].clientY;
      ivPanX = ivX; ivPanY = ivY;
    }
  }
  function ivOnMove(e) {
    if (e.touches.length === 2) {
      e.preventDefault();
      var s = ivStartScale * (ivDist(e.touches) / ivStartDist);
      ivScale = Math.min(8, Math.max(1, s));
      if (ivScale <= 1.01) { ivX = 0; ivY = 0; }
      ivMoved = true;
      ivApply();
    } else if (e.touches.length === 1 && ivScale > 1.01) {
      e.preventDefault();
      ivX = ivPanX + (e.touches[0].clientX - ivStartX);
      ivY = ivPanY + (e.touches[0].clientY - ivStartY);
      if (Math.abs(ivX - ivPanX) + Math.abs(ivY - ivPanY) > 8) ivMoved = true;
      ivApply();
    }
  }
  function ivOnEnd() {
    if (ivScale <= 1.01) { ivScale = 1; ivX = 0; ivY = 0; ivApply(); }
  }
  function ivOnClick(e) {
    if (!ivMoved) return;
    ivMoved = false;
    /* 拖动/缩放刚结束的那一下点击别当成「点背景关闭」——
       但点在按钮上（关闭 / 下载 …）必须放行，否则关不掉（实测踩过）。 */
    if (e.target && e.target.closest && e.target.closest("button")) return;
    e.stopPropagation();
    e.preventDefault();
  }
  function syncImageViewer() {
    var found = imageViewer();
    if (!found) { ivBox = null; ivImg = null; ivWasOpen = false; return; }
    if (found.box !== ivBox) {
      ivBox = found.box;
      ivImg = found.img;
      ivBox.classList.add("dshm-iv");
      ivReset();                                   /* 新的一次打开：从 1× 开始 */
      ivBox.addEventListener("touchstart", ivOnStart, { passive: false });
      ivBox.addEventListener("touchmove", ivOnMove, { passive: false });
      ivBox.addEventListener("touchend", ivOnEnd, { passive: true });
      ivBox.addEventListener("click", ivOnClick, true);
    } else {
      ivImg = found.img || ivImg;
      if (!ivWasOpen) ivReset();                   /* 同一元素再次打开，也要归零 */
    }
    ivWasOpen = true;
  }

  /* ---------- 点会话 / 点别处 ---------- */
  function suppressComposerFocus(ms) {
    var until = Date.now() + ms;
    var timer = window.setInterval(function () {
      if (Date.now() > until || userTouchedEditor) { window.clearInterval(timer); return; }
      var el = document.activeElement;
      if (!el) return;
      var tag = (el.tagName || "").toLowerCase();
      if (tag === "textarea" || tag === "input" || el.isContentEditable === true) el.blur();
    }, 100);
  }
  document.addEventListener("pointerdown", function (event) {
    var t = event.target;
    if (t && t.closest && t.closest("textarea, input, [contenteditable=true]")) userTouchedEditor = true;
  }, true);
  document.addEventListener("click", function (event) {
    var t = event.target;
    if (!t || !t.closest) return;
    /* 打开会话（会话行 / 搜索结果行）才收起抽屉；
       项目、分组这类「展开/收起」行带 aria-expanded，点它们只切换展开状态，抽屉保持打开 */
    var hit = t.closest('[class*="_sessionRow"], [class*="_searchResultRow"], [data-session-id], [role="treeitem"]');
    if (hit && !hit.hasAttribute("aria-expanded")) {
      /* 关键：只有**我们自己的抽屉**开着时才收（isDrawerOpen 只在窄屏门控里被置上）。
         桌面窗口同样会加载这份注入（桌面版走桥），它的侧栏本来就是展开的——
         不加这个判断，桌面端一点会话就会去点产品的「收起侧边栏」，把侧栏收掉。 */
      if (isDrawerOpen()) window.setTimeout(closeDrawer, 220);
      if (window.innerWidth <= MOBILE_MAX_WIDTH) suppressComposerFocus(1200);   /* 只有手机端才需要防键盘弹出 */
      return;
    }
    /* 芯片列表只是「挑选插件」用的：点中某一枚就把它收起来。
       插件自己的面板（比如网络监视器固定在右上、z-index 60）需要那块地方显示
       「重新检测 / 关闭」，列表赖着不走就会压住它们 —— 用户点开插件后反而关不掉。 */
    if (isPanelOpen() && t.closest && t.closest("[data-dshm-chip]")) { setPanel(false); return; }
    if (isPanelOpen() && !t.closest("#dshm-plugin-toggle")) setPanel(false);
  }, true);

  /* ---------- 被压缩项的悬浮信息面板 ---------- */
  function hideInfo() {
    var el = document.getElementById("dshm-info");
    if (el) el.remove();
  }
  function showInfo(text, anchorEl) {
    if (!text) return;
    hideInfo();
    var box = document.createElement("div");
    box.id = "dshm-info";
    box.textContent = text;
    document.body.appendChild(box);
    var top = 10;
    if (anchorEl) top = Math.round(anchorEl.getBoundingClientRect().bottom + 8);
    box.style.top = Math.max(2, top) + "px";
  }
  document.addEventListener("click", function (event) {
    var t = event.target;
    if (!t || !t.closest) return;
    var crumb = t.closest('nav[class*="_crumbs"] button, nav[class*="_crumbs"] span[class*="crumb"], div[class*="_headerActions"] span[class*="_label"]');
    if (crumb) {
      // 预设 chip 的完整说明在 title 属性里（比可见文字更长）
      var full = (crumb.getAttribute && crumb.getAttribute("title")) || (crumb.innerText || crumb.textContent || "").trim();
      if (full) showInfo(full, crumb);
      return;
    }
    if (!t.closest("#dshm-info") && !t.closest("#dshm-plugin-toggle")) hideInfo();
  }, true);

  /** 当前会话的 crumb 是 disabled 的，收不到点击事件；去掉 disabled 才能点开完整标题。 */
  function enableCrumbs() {
    var list = document.querySelectorAll('nav[class*="_crumbs"] button[disabled]');
    for (var i = 0; i < list.length; i++) {
      list[i].disabled = false;
      list[i].setAttribute("data-dshm-crumb", "1");
    }
  }

  /* 这一层是「手机端适配」：同一份注入也会发到桌面窗口（桌面窗口经由桥打开），
   * 桌面宽度 >720px 时绝不能在它的顶栏加 ☰/插件药丸——所以宽屏直接拆掉我们加的东西。
   * 阈值与 mobile-tweaks.css 的 @media (max-width:720px) 对齐。 */
  var MOBILE_MAX_WIDTH = 720;
  function teardownMobileChrome() {
    var ids = ["dshm-menu", "dshm-plugin-toggle", "dshm-scrim", "dshm-info"];
    var removed = false;
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (el) { el.remove(); removed = true; }
    }
    var classes = ["dshm-sidebar-open", "dshm-rightbar-open", "dshm-plugins-open"];
    for (var j = 0; j < classes.length; j++) {
      if (document.body.classList.contains(classes[j])) { document.body.classList.remove(classes[j]); removed = true; }
    }
    return removed;
  }
  function tick() {
    if (!document.body) return;   /* 同上：body 未就绪时什么都不做（DOMContentLoaded 后会立刻补一次） */
    if (window.innerWidth > MOBILE_MAX_WIDTH) { teardownMobileChrome(); return; }
    markRightbar();
    markSidebar();
    ensureMenu();
    enableCrumbs();
    tagChips();
    clampChipPanels();
    syncImageViewer();
    ensurePill();
  }
  try {
    new MutationObserver(tick).observe(document.documentElement, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"]
    });
  } catch (error) { /* 观察器不可用就靠定时器 */ }
  window.addEventListener("resize", tick);
  window.addEventListener("scroll", tick, true);
  setInterval(tick, 1000);

  /* 本脚本注入在 </head> 之前（__DSH_TRANSPORT__ 必须先于产品脚本生效），
   * 所以初始化要等 body 就绪：否则 setPanel/tick 里的 document.body 是 null。
   * 之前的写法在这里抛 TypeError，连带把紧随其后的首次 tick() 也跳过了——
   * 表现是顶栏要等 1 秒后的定时器才被整理。 */
  function boot() { setPanel(false); tick(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();

/* ---------------------- 本设备的显示（外观 / 字号） ----------------------
 * 客户端方案：值存在桥上（/__display），这里只负责应用。用的是 DSH 自己那三行写法
 * （color-scheme、body[data-ds-dark-theme]、--dsh-content-font-size），所以观感与原生一致，
 * 也不依赖 DSH 的任何内部接口 —— 它换成 remote/mux 之后，挂接口的旧做法就碎过一次。
 * 「跟随系统」会监听系统配色变化：系统切深浅，不刷新也立刻生效。 */
(function () {
  var override = null;
  function systemDark() { try { return window.matchMedia("(prefers-color-scheme: dark)").matches; } catch (error) { return false; } }
  function apply() {
    if (!override || !document.body) return;
    var pref = String(override.preference || "");
    var size = Number(override.fontSize);
    if (pref === "light" || pref === "dark" || pref === "system") {
      var dark = pref === "dark" || (pref === "system" && systemDark());
      document.documentElement.style.colorScheme = dark ? "dark" : "light";
      if (dark) document.body.setAttribute("data-ds-dark-theme", ""); else document.body.removeAttribute("data-ds-dark-theme");
    }
    if (size >= 12 && size <= 17) document.body.style.setProperty("--dsh-content-font-size", size + "px");
  }
  function load() {
    fetch("/__display", { credentials: "same-origin" }).then(function (r) { return r.json(); }).then(function (info) {
      override = info && info.value ? info.value : null;
      if (!override) return;
      apply();
      try { window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", apply); } catch (error) { /* 老内核没有 addEventListener */ }
    }).catch(function () { /* 桥不在（直连 3080）时静默跳过 */ });
  }
  // 面板改完立刻生效：面板和这段脚本同页，直接派事件即可
  window.addEventListener("dshm-display-changed", function (event) {
    override = event && event.detail ? event.detail : null;
    apply();
  });
  window.addEventListener("focus", apply);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) apply(); });
  // 页面已经渲染出来之后，DSH 的主题运行时可能再写一次属性 —— 这里隔一小会儿补一次
  window.addEventListener("load", function () { setTimeout(apply, 800); setTimeout(apply, 2500); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", load, { once: true });
  else load();
})();
/* -------------------- 「手机端」分区的导航图标 --------------------
 * DSH 的 navIcon() 按分区 id 硬编码（models / agent-presets / plugins，其余一律齿轮），
 * 插槽只接受 id/order/label，给不了自定义图标 —— 所以在页面里把这一行换掉：
 * 用 mask 把原图形替换成手机轮廓，颜色走 currentColor，深浅色主题都正常。 */
(function () {
  var PHONE = "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'>"
    + "<rect x='4.3' y='1.6' width='7.4' height='12.8' rx='2.1' fill='none' stroke='%23000' stroke-width='1.4'/>"
    + "<path d='M7 12.5h2' stroke='%23000' stroke-width='1.4' stroke-linecap='round'/></svg>\")";
  function mark() {
    var icons = document.querySelectorAll('svg[class*="navIcon"]');
    for (var i = 0; i < icons.length; i++) {
      var svg = icons[i];
      if (svg.getAttribute('data-dshm-phone') === '1') continue;
      var row = svg.parentElement;
      if (!row || (row.textContent || '').indexOf('手机端') < 0) continue;
      svg.setAttribute('data-dshm-phone', '1');
      svg.style.maskImage = PHONE; svg.style.webkitMaskImage = PHONE;
      svg.style.maskSize = 'contain'; svg.style.webkitMaskSize = 'contain';
      svg.style.maskRepeat = 'no-repeat'; svg.style.maskPosition = 'center';
      svg.style.backgroundColor = 'currentColor';
    }
  }
  function boot() { mark(); setInterval(mark, 1500); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
/* -------------------- 文件下载 + 预览手势缩放 --------------------
 * 1) 文件行的 ⤓：交给桥的 /__file（Android 的 DownloadListener 转交系统下载器）。
 * 2) 预览：产品按**原始尺寸**渲染、且没有缩放入口。这里不加任何常驻控件
 *    （常驻控件会挡住输入框）——改成**双指捏合缩放**（10%–2000%）+ **长按菜单**
 *    （下载到手机 / 适应宽度 / 1:1）。
 *    **只对图片生效**：图片是 [data-image-preview] > img；PDF 是 [data-pdf-page] > canvas，
 *    产品自己用 `width:min(var(--pdf-page-width),100%)` 排版、canvas.width 是设备像素后备缓冲，
 *    套上图片那套缩放会把整页撑成 dpr 倍、分页排版全乱 —— 所以 PDF 完全保持产品原样，
 *    长按菜单也只留「下载到手机」。
 *    下载目标路径直接从 [data-document-preview] 上的
 *    dsh-resource://file/session/<sid>/<path> 解析，所以从会话里点开的预览也能下载，
 *    不依赖文件树。
 * ---------------------------------------------------------------- */
(function () {
  var MIN = 0.1, MAX = 20;
  var scale = null;              /* null = 适宽；否则为倍数 */
  var lastFile = { path: "", name: "" };
  var menuEl = null, pressTimer = 0, pinch = null, pressStart = null;

  function list(sel, root) { return [].slice.call((root || document).querySelectorAll(sel)); }
  function previewRoot() { return document.querySelector("[data-document-preview]"); }
  /* ---------- 先分清预览的是图片还是 PDF ----------
   * 图片：[data-image-preview] > img（产品按原始尺寸撑开）
   * PDF ：[data-pdf-page] > canvas（一页一个；canvas.width 是**设备像素**后备缓冲，
   *       显示宽度由产品 CSS `width:min(var(--pdf-page-width),100%)` 决定 —— 两个量纲）。
   * 缩放（适宽 / 捏合 / 1:1）只对图片有意义：对 PDF 套用等于把内联 width 写成设备像素值，
   * 整页会被撑成 dpr 倍、排版全乱。所以先判形态，PDF 一律不进缩放管线。 */
  function visibleSize(el) {
    if (!el || el.offsetParent === null) return null;
    var r = el.getBoundingClientRect();
    return r.width > 40 && r.height > 40 ? r : null;
  }
  function anyVisible(nodes) {
    for (var i = 0; i < nodes.length; i++) if (visibleSize(nodes[i])) return true;
    return false;
  }
  function pdfNodes(root) { return list("[data-pdf-page]", root || previewRoot() || document); }
  function imageNodes(root) { return list("[data-image-preview] img", root || previewRoot() || document); }
  /** "" = 没有预览内容；"image" = 图片（可缩放）；"pdf" = PDF（产品原样，一概不碰） */
  function previewKind() {
    var root = previewRoot();
    if (!root) return "";
    if (anyVisible(pdfNodes(root))) return "pdf";
    return anyVisible(imageNodes(root)) ? "image" : "";
  }
  /** 参与缩放的元素。PDF 返回空数组 —— 这是「只缩放图片」的判据本身。 */
  function media() {
    var root = previewRoot();
    if (!root) return [];
    if (anyVisible(pdfNodes(root))) return [];
    return imageNodes(root);
  }
  function naturalWidth(el) {
    if (el.tagName === "IMG") return el.naturalWidth || el.width || 0;
    return el.width || 0;
  }
  function currentScale() {
    if (scale !== null) return scale;
    var nodes = media();
    if (!nodes.length) return 1;
    var nw = naturalWidth(nodes[0]);
    var shown = nodes[0].getBoundingClientRect().width;
    return nw > 0 && shown > 0 ? shown / nw : 1;
  }
  function setFit() {
    if (previewKind() !== "image") return;        /* PDF / 无内容：不插手 */
    scale = null;
    var nodes = media();
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].style.width = "";
      nodes[i].style.height = "";
      nodes[i].style.maxWidth = "";
    }
    if (document.body.className.indexOf("dshm-pv-fit") < 0) document.body.classList.add("dshm-pv-fit");
  }
  function setScale(next) {
    if (previewKind() !== "image") return;
    scale = Math.min(MAX, Math.max(MIN, next));
    document.body.classList.remove("dshm-pv-fit");
    var nodes = media();
    for (var i = 0; i < nodes.length; i++) {
      var nw = naturalWidth(nodes[i]);
      if (!nw) continue;
      nodes[i].style.maxWidth = "none";
      nodes[i].style.height = "auto";
      nodes[i].style.width = Math.round(nw * scale) + "px";
    }
  }
  function inPreview(target) { return !!(target && target.closest && target.closest("[data-document-preview]")); }

  /* ---------- 下载 ---------- */
  /** 只认「看起来真的是绝对路径」的结果：当前版本的 data-document-preview 是合成 tab id
   *  （形如 @deepseek-ai/.../image），早期版本直接拿去下载会 404 —— 所以必须校验。 */
  function looksLikePath(value) {
    if (!value || typeof value !== "string") return false;
    if (value.indexOf("@") >= 0 || value.indexOf("dsh-resource") >= 0) return false;
    return /^[A-Za-z]:[\\/]/.test(value) || value.charAt(0) === "/" || /^\\\\/.test(value);
  }
  function decodeAddress(address) {
    if (!address) return "";
    var rest = String(address).replace(/^dsh-resource:\/\/file\//, "");
    var parts = rest.split("/");
    if (parts[0] === "session") parts.splice(0, 2);       /* 去掉 session/<sid> */
    var decoded = [];
    for (var i = 0; i < parts.length; i++) {
      try { decoded.push(decodeURIComponent(parts[i])); } catch (error) { decoded.push(parts[i]); }
    }
    var joined = decoded.join("/");
    return looksLikePath(joined) ? joined : "";
  }
  /* 路径来源（按可靠性排序）：
     ① 产品把展示路径挂在 title 上（预览头部/标签），形如 C:\... 或 /home/...；
     ② 文件树里最近点开的那个文件；
     ③ data-document-preview 上万一给的是真实资源地址，也能解。（实测当前版本是合成 tab id，解不出来。） */
  function pathFromTitle() {
    var nodes = document.querySelectorAll("#dshm-pv-menu, [title]");
    var best = "";
    for (var i = 0; i < nodes.length; i++) {
      var t = nodes[i].getAttribute("title") || "";
      if (t.length < 4 || t.length > 400) continue;
      if (!/[\\/]/.test(t)) continue;
      var el = nodes[i];
      var r = el.getBoundingClientRect();
      if (r.width < 1 && r.height < 1) continue;
      if (t.length > best.length) best = t;
    }
    return best;
  }
  function currentPath() {
    var fromTitle = pathFromTitle();                 /* ① 预览头部 title 上的展示路径（最可靠） */
    if (fromTitle) return fromTitle;
    if (lastFile.path) return lastFile.path;         /* ② 文件树里最近点开的文件 */
    var root = previewRoot();                        /* ③ 兜底：真实资源地址（当前版本解不出来） */
    var fromAddress = root ? decodeAddress(root.getAttribute("data-document-preview")) : "";
    return fromAddress || "";
  }
  function baseName(p) { var at = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")); return at < 0 ? p : p.slice(at + 1); }
  function download(path, name) {
    if (!path) return false;
    var a = document.createElement("a");
    a.href = "/__file?path=" + encodeURIComponent(path);
    a.rel = "noopener";
    if (name) a.setAttribute("download", name);
    document.body.appendChild(a);
    a.click();
    window.setTimeout(function () { if (a.parentNode) a.parentNode.removeChild(a); }, 0);
    return true;
  }

  /* ---------- 文件行的 ⤓ ---------- */
  function nameOf(li) { var n = li.querySelector('[class*="_name"]'); return n ? String(n.textContent || "").trim() : ""; }
  function addRowButton(li) {
    if (li.getAttribute("data-dshm-dl") === "1") return;
    li.setAttribute("data-dshm-dl", "1");
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "dshm-dl";
    btn.setAttribute("aria-label", "下载到手机");
    btn.textContent = "\u2913";
    btn.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      download(li.getAttribute("data-files-path"), nameOf(li));
    });
    li.appendChild(btn);
  }
  function markRows() {
    var rows = list('li[data-files-entry="file"][data-files-path]');
    for (var i = 0; i < rows.length; i++) addRowButton(rows[i]);
  }
  var menuOpenedAt = 0;
  document.addEventListener("click", function (event) {
    var t = event.target;
    if (!t || !t.closest) return;
    /* 长按抬手会补一次 click：别拿它把刚弹出的菜单关掉 */
    if (Date.now() - menuOpenedAt < 600) return;
    if (t.closest("#dshm-pv-menu")) return;      /* 点在菜单内部更不该关 */
    var li = t.closest('li[data-files-entry="file"][data-files-path]');
    if (li) { lastFile = { path: li.getAttribute("data-files-path") || "", name: nameOf(li) }; return; }
    hideMenu();
  }, true);

  /* ---------- 长按菜单 ---------- */
  function hideMenu() { if (menuEl && menuEl.parentNode) { menuEl.parentNode.removeChild(menuEl); } menuEl = null; }
  function showMenu(x, y) {
    hideMenu();
    var path = currentPath();
    var zoomable = previewKind() === "image";     /* 只有图片才给缩放两项 */
    var box = document.createElement("div");
    box.id = "dshm-pv-menu";
    var mk = function (text, handler, disabled) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      if (disabled) b.disabled = true;
      b.addEventListener("click", function (event) { event.preventDefault(); event.stopPropagation(); hideMenu(); if (!disabled) handler(); });
      box.appendChild(b);
      return b;
    };
    mk("\u2913  下载到手机", function () { download(path, baseName(path)); }, !path);
    if (zoomable) {                                /* PDF：只留下载，缩放两项不出现 */
      mk("适应宽度", function () { setFit(); });
      mk("1:1 原始大小", function () { setScale(1); });
    }
    document.body.appendChild(box);
    var rect = box.getBoundingClientRect();
    box.style.left = Math.max(6, Math.min(x - 20, window.innerWidth - rect.width - 6)) + "px";
    box.style.top = Math.max(6, Math.min(y, window.innerHeight - rect.height - 6)) + "px";
    menuEl = box;
    menuOpenedAt = Date.now();
  }

  /* ---------- 双指捏合 ---------- */
  function distance(touches) {
    var dx = touches[0].clientX - touches[1].clientX;
    var dy = touches[0].clientY - touches[1].clientY;
    return Math.sqrt(dx * dx + dy * dy) || 1;
  }
  document.addEventListener("touchstart", function (event) {
    if (!inPreview(event.target)) return;
    var kind = previewKind();
    if (!kind) return;
    if (event.touches.length === 2) {
      window.clearTimeout(pressTimer);
      if (kind !== "image") return;              /* PDF：双指不缩放，也不拦产品/浏览器的手势 */
      pinch = { start: distance(event.touches), scale: currentScale() };
      event.preventDefault();
      return;
    }
    if (event.touches.length === 1) {
      var t = event.touches[0];
      pressStart = { x: t.clientX, y: t.clientY };
      window.clearTimeout(pressTimer);
      pressTimer = window.setTimeout(function () { showMenu(t.clientX, t.clientY); }, 520);
    }
  }, { passive: false });
  document.addEventListener("touchmove", function (event) {
    if (pinch && event.touches.length === 2) {
      setScale(pinch.scale * (distance(event.touches) / pinch.start));
      event.preventDefault();
      return;
    }
    if (pressStart && event.touches.length === 1) {
      var t = event.touches[0];
      if (Math.abs(t.clientX - pressStart.x) + Math.abs(t.clientY - pressStart.y) > 12) window.clearTimeout(pressTimer);
    }
  }, { passive: false });
  document.addEventListener("touchend", function (event) {
    if (event.touches.length < 2) pinch = null;
    if (event.touches.length === 0) window.clearTimeout(pressTimer);
  }, { passive: true });
  document.addEventListener("contextmenu", function (event) { if (inPreview(event.target)) event.preventDefault(); }, true);

  /* ---------- 循环：只做幂等写入，绝不用 MutationObserver 驱动（会自激死循环） ---------- */
  /* 预览这一摊只对「手机/平板/窄窗口」生效：宽屏 PC 上保持产品原样（原始尺寸 + 滚动）。
     触屏优先判断——手机横屏也可能超过 720px，而 PC 基本没有触摸点。
     ⤓ 下载按钮不设门控：PC 上同样有用，也不改变产品的任何行为。 */
  function mobileish() {
    try { if (navigator.maxTouchPoints > 0) return true; } catch (error) { /* 老内核没有这个属性 */ }
    return window.innerWidth <= 720;
  }
  function clearFit() {
    if (document.body.className.indexOf("dshm-pv-fit") >= 0) document.body.classList.remove("dshm-pv-fit");
  }
  function tick() {
    markRows();
    if (!mobileish()) {
      clearFit();
      if (menuEl) hideMenu();
      return;
    }
    var kind = previewKind();
    if (kind === "pdf") {
      /* PDF：产品原样 —— 摘掉可能残留的「适宽」类、丢掉图片那边的倍数，
         但**别**关长按菜单（PDF 的菜单只剩「下载到手机」，还有用）。 */
      scale = null;
      clearFit();
      return;
    }
    var has = kind === "image";
    if (has && scale !== null) {
      /* 倍数只对「挂着我们写的内联宽度」的那个节点有效：产品重渲染 / 换了一张图以后
         节点是新的（内联样式随之消失），此时旧的倍数已经没有任何意义 —— 丢掉它，重新适宽。 */
      var nodes = media();
      if (!nodes.length || !nodes[0].style.width) scale = null;
    }
    if (has && scale === null && document.body.className.indexOf("dshm-pv-fit") < 0) setFit();
    if (!has && menuEl) hideMenu();
  }
  function boot() { tick(); window.setInterval(tick, 700); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();
/* -------------------- 安卓返回键：先关浮层，再收边栏 --------------------
 * 手机上没有 Esc：系统返回键在 WebView 里会走「后退/重载」，把用户正在看的位置弄丢。
 * 这里暴露一个 window.__dshmBack()，由 App（≥1.3.5）在 onBackPressed 里调用：
 *   返回 true  = 这一下已经消费掉（关掉了长按菜单 / 插件面板 / 左抽屉 / 右栏）
 *   返回 false = 页面不管，交给 App 自己决定（退到后台，不重载）
 * 判据全部走 DOM 与可见性：产品里「打开/收起」两个按钮在 DOM 里始终并存，
 * 不查 visibility 就会在收起态误点「收起右侧边栏」——那等于又把它打开了。
 * -------------------------------------------------------------------- */
(function () {
  function visibleButton(re) {
    var btns = document.querySelectorAll("button[aria-label]");
    for (var i = 0; i < btns.length; i++) {
      var label = btns[i].getAttribute("aria-label") || "";
      if (!re.test(label)) continue;
      var style = window.getComputedStyle(btns[i]);
      var rect = btns[i].getBoundingClientRect();
      if (style.visibility === "hidden" || style.display === "none" || rect.width < 1 || rect.height < 1) continue;
      return btns[i];
    }
    return null;
  }
  window.__dshmBack = function () {
    var menu = document.getElementById("dshm-pv-menu");            /* ① 预览长按菜单 */
    if (menu) { if (menu.parentNode) menu.parentNode.removeChild(menu); return true; }
    var pill = document.getElementById("dshm-plugin-toggle");      /* ② 「插件」面板 */
    if (pill && pill.classList.contains("dshm-open")) { pill.click(); return true; }
    var left = visibleButton(/收起侧边栏|收起导航|Collapse sidebar/i);  /* ③ 左抽屉 */
    if (left) { left.click(); return true; }
    var right = visibleButton(/收起右侧边栏|收起右侧|Collapse right/i); /* ④ 右栏（预览所在） */
    if (right) { right.click(); return true; }
    return false;
  };
})();
