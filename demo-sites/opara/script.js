// Меню на телефоне, статус «открыто/закрыто» по времени Петербурга и мягкое появление блоков.
(function () {
  var toggle = document.querySelector('.menu-toggle');
  var nav = document.getElementById('site-nav');

  function setMenu(open) {
    if (!toggle) return;
    toggle.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('nav-open', open);
  }

  if (toggle && nav) {
    toggle.addEventListener('click', function () {
      setMenu(toggle.getAttribute('aria-expanded') !== 'true');
    });
    nav.addEventListener('click', function (e) {
      if (e.target.closest('a')) setMenu(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') setMenu(false);
    });
  }

  var status = document.querySelector('.open-status');
  if (status) {
    var open = Number(status.dataset.open);
    var close = Number(status.dataset.close);
    var hour = Number(
      new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', hour: 'numeric', hourCycle: 'h23' }).format(new Date())
    );
    var isOpen = hour >= open && hour < close;
    status.textContent = isOpen ? 'Открыто до ' + close + ':00' : 'Закрыто, откроемся в ' + open + ':00';
    status.classList.toggle('is-open', isOpen);
    var item = status.closest('.status-item');
    if (item) item.hidden = false;
  }

  var items = document.querySelectorAll('.reveal');
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!('IntersectionObserver' in window) || reduce) {
    items.forEach(function (el) {
      el.classList.add('in');
    });
    return;
  }
  var io = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('in');
          io.unobserve(entry.target);
        }
      });
    },
    { rootMargin: '0px 0px -8% 0px' }
  );
  items.forEach(function (el) {
    io.observe(el);
  });
})();
