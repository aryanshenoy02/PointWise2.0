(function () {
  'use strict';

  const POINTER_SVG =
    '<svg width="36" height="36" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M4 2L4 20L8.5 15.5L12.5 22L15 20.5L11 14L17 14L4 2Z" fill="#4285F4" stroke="white" stroke-width="1.5" stroke-linejoin="round"/>' +
    '</svg>';

  const ANIMATION_DURATION_MS = 600;
  const FADE_DURATION_MS = 220;
  const POSITION_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
  const POINTER_OFFSET_X = 14;
  const POINTER_OFFSET_Y = 14;

  let pointerEl = null;
  let innerEl = null;
  let styleEl = null;
  let trackedElement = null;
  let listenersAttached = false;
  let activeAnimationCleanup = null;

  function ensureStyles() {
    if (styleEl && styleEl.isConnected) {
      return;
    }
    const existing = document.querySelector('style[data-pointflow="true"]');
    if (existing) {
      styleEl = existing;
      return;
    }
    styleEl = document.createElement('style');
    styleEl.setAttribute('data-pointflow', 'true');
    styleEl.textContent =
      '@keyframes pointflow-bounce {' +
      '  0%, 100% { transform: translateY(0); }' +
      '  50% { transform: translateY(-6px); }' +
      '}' +
      '.pointflow-pointer-bouncing {' +
      '  animation: pointflow-bounce 1s ease-in-out infinite;' +
      '}';
    (document.head || document.documentElement).appendChild(styleEl);
  }

  function getTargetPosition(element) {
    const rect = element.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    return {
      x: centerX - POINTER_OFFSET_X,
      y: centerY - POINTER_OFFSET_Y
    };
  }

  function getBottomRightStartPosition() {
    const width = window.innerWidth || document.documentElement.clientWidth || 1024;
    const height = window.innerHeight || document.documentElement.clientHeight || 768;
    return {
      x: Math.max(0, width - 48),
      y: Math.max(0, height - 48)
    };
  }

  function getOffScreenPosition() {
    const width = window.innerWidth || document.documentElement.clientWidth || 1024;
    const height = window.innerHeight || document.documentElement.clientHeight || 768;
    return {
      x: width + 48,
      y: height + 48
    };
  }

  function applyPosition(x, y) {
    if (!pointerEl) {
      return;
    }
    pointerEl.style.left = x + 'px';
    pointerEl.style.top = y + 'px';
  }

  function setPositionTransition(enabled) {
    if (!pointerEl) {
      return;
    }
    const opacityTransition = 'opacity ' + FADE_DURATION_MS + 'ms ease';
    if (enabled) {
      pointerEl.style.transition =
        'left ' + ANIMATION_DURATION_MS + 'ms ' + POSITION_EASING + ', ' +
        'top ' + ANIMATION_DURATION_MS + 'ms ' + POSITION_EASING + ', ' +
        opacityTransition;
    } else {
      pointerEl.style.transition = opacityTransition;
    }
  }

  function cancelActiveAnimation() {
    if (typeof activeAnimationCleanup === 'function') {
      activeAnimationCleanup();
      activeAnimationCleanup = null;
    }
  }

  function handleViewportChange() {
    if (trackedElement) {
      updatePosition(trackedElement);
    }
  }

  function attachViewportListeners() {
    if (listenersAttached) {
      return;
    }
    window.addEventListener('scroll', handleViewportChange, { capture: true, passive: true });
    window.addEventListener('resize', handleViewportChange, { passive: true });
    listenersAttached = true;
  }

  function detachViewportListeners() {
    if (!listenersAttached) {
      return;
    }
    window.removeEventListener('scroll', handleViewportChange, { capture: true });
    window.removeEventListener('resize', handleViewportChange);
    listenersAttached = false;
  }

  function create() {
    ensureStyles();

    if (pointerEl && pointerEl.isConnected) {
      return pointerEl;
    }

    if (!pointerEl) {
      pointerEl = document.createElement('div');
      pointerEl.setAttribute('data-pointflow', 'true');
      pointerEl.style.position = 'fixed';
      pointerEl.style.zIndex = '2147483647';
      pointerEl.style.pointerEvents = 'none';
      pointerEl.style.userSelect = 'none';
      pointerEl.style.width = '36px';
      pointerEl.style.height = '36px';
      pointerEl.style.opacity = '0';
      pointerEl.style.willChange = 'left, top, opacity';
      setPositionTransition(false);

      const offScreen = getOffScreenPosition();
      applyPosition(offScreen.x, offScreen.y);

      innerEl = document.createElement('div');
      innerEl.setAttribute('data-pointflow', 'true');
      innerEl.style.pointerEvents = 'none';
      innerEl.style.width = '36px';
      innerEl.style.height = '36px';
      innerEl.style.filter = 'drop-shadow(0 2px 6px rgba(0, 0, 0, 0.35))';
      innerEl.innerHTML = POINTER_SVG;

      pointerEl.appendChild(innerEl);
    }

    const parent = document.body || document.documentElement;
    if (parent && !pointerEl.isConnected) {
      parent.appendChild(pointerEl);
    }

    return pointerEl;
  }

  function animateBetweenPositions(startPos, endPos, targetElement) {
    create();
    cancelActiveAnimation();
    stopBounce();

    trackedElement = null;

    setPositionTransition(false);
    applyPosition(startPos.x, startPos.y);
    pointerEl.style.opacity = '1';

    // Force reflow so the browser commits the starting coordinates before transitioning.
    void pointerEl.offsetWidth;

    setPositionTransition(true);
    applyPosition(endPos.x, endPos.y);

    return new Promise(function (resolve) {
      let settled = false;
      let timerId = null;

      function finish(cancelled) {
        if (settled) {
          return;
        }
        settled = true;
        if (timerId !== null) {
          clearTimeout(timerId);
          timerId = null;
        }
        if (pointerEl) {
          pointerEl.removeEventListener('transitionend', onTransitionEnd);
        }
        if (activeAnimationCleanup === cancel) {
          activeAnimationCleanup = null;
        }
        if (!cancelled && pointerEl) {
          if (targetElement && targetElement.isConnected) {
            updatePosition(targetElement);
          }
          startBounce();
        }
        resolve(pointerEl);
      }

      function cancel() {
        finish(true);
      }

      function onTransitionEnd(event) {
        if (event.target === pointerEl && (event.propertyName === 'left' || event.propertyName === 'top')) {
          finish(false);
        }
      }

      activeAnimationCleanup = cancel;
      pointerEl.addEventListener('transitionend', onTransitionEnd);
      timerId = setTimeout(function () {
        finish(false);
      }, ANIMATION_DURATION_MS + 60);
    });
  }

  function animateTo(element) {
    if (!element || typeof element.getBoundingClientRect !== 'function') {
      return Promise.reject(new Error('PointFlowPointer.animateTo requires a valid DOM element.'));
    }
    const startPos = getBottomRightStartPosition();
    const endPos = getTargetPosition(element);
    return animateBetweenPositions(startPos, endPos, element);
  }

  function animateFromTo(startElement, endElement) {
    if (
      !startElement ||
      typeof startElement.getBoundingClientRect !== 'function' ||
      !endElement ||
      typeof endElement.getBoundingClientRect !== 'function'
    ) {
      return Promise.reject(new Error('PointFlowPointer.animateFromTo requires valid start and end DOM elements.'));
    }
    const startPos = getTargetPosition(startElement);
    const endPos = getTargetPosition(endElement);
    return animateBetweenPositions(startPos, endPos, endElement);
  }

  function startBounce() {
    if (!innerEl) {
      return;
    }
    ensureStyles();
    innerEl.classList.add('pointflow-pointer-bouncing');
  }

  function stopBounce() {
    if (!innerEl) {
      return;
    }
    innerEl.classList.remove('pointflow-pointer-bouncing');
  }

  function hide() {
    cancelActiveAnimation();
    stopBounce();
    trackedElement = null;
    detachViewportListeners();
    if (!pointerEl) {
      return;
    }
    setPositionTransition(false);
    pointerEl.style.opacity = '0';
  }

  function show() {
    create();
    pointerEl.style.opacity = '1';
  }

  function updatePosition(element) {
    const target = element || trackedElement;
    if (!target || typeof target.getBoundingClientRect !== 'function' || !target.isConnected) {
      return;
    }
    create();
    trackedElement = target;
    attachViewportListeners();
    setPositionTransition(false);
    const pos = getTargetPosition(target);
    applyPosition(pos.x, pos.y);
  }

  function destroy() {
    cancelActiveAnimation();
    stopBounce();
    detachViewportListeners();
    trackedElement = null;

    if (pointerEl && pointerEl.parentNode) {
      pointerEl.parentNode.removeChild(pointerEl);
    }
    if (styleEl && styleEl.parentNode) {
      styleEl.parentNode.removeChild(styleEl);
    }

    pointerEl = null;
    innerEl = null;
    styleEl = null;
  }

  window.PointFlowPointer = {
    create: create,
    animateTo: animateTo,
    animateFromTo: animateFromTo,
    startBounce: startBounce,
    stopBounce: stopBounce,
    hide: hide,
    show: show,
    updatePosition: updatePosition,
    destroy: destroy
  };
})();
