// Choose a display copy without changing the stored thumbnail.
export function coverEdge(width, density) {
  return width > 0 && width * density <= 320 ? 320 : 480;
}

// A slot covers both the native read and decoding. Start at most one image per
// frame so a single intersection batch doesn't update every card at once.
export function thumbnailQueue(read) {
  const pending = new Set();
  let active = 0;
  let frame;

  function schedule() {
    if (frame !== undefined || active >= 2 || !pending.size) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      const card = pending.values().next().value;
      pending.delete(card);
      active++;
      card.requested = true;
      const request = { card };
      card.request = request;
      load(request, card.item.id).finally(finish);
      schedule();
    });
  }

  function finish() {
    active--;
    schedule();
  }

  function release(card) {
    if (!card.url) return;
    card.image.removeAttribute('src');
    URL.revokeObjectURL(card.url);
    card.url = undefined;
  }

  // Native reads cannot be cancelled. Keep only a detachable reference to
  // the card across awaits so a slow read cannot pin an entire removed grid.
  async function load(request, id) {
    try {
      const bytes = await read(id, request.card.edge);
      if (!request.card) return;
      const data = Array.isArray(bytes) ? new Uint8Array(bytes) : bytes;
      const type = new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, 1)[0] === 137 ? 'image/png' : 'image/jpeg';
      request.card.url = URL.createObjectURL(new Blob([data], { type }));
      request.card.image.src = request.card.url;
      await request.card.image.decode();
      if (request.card) request.card.image.hidden = false;
    } catch {
      if (request.card) release(request.card);
    } finally {
      if (request.card) request.card.request = undefined;
    }
  }

  function unqueue(card) {
    pending.delete(card);
    if (!pending.size && frame !== undefined) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }
  }

  return {
    visibility(card, visible) {
      if (!visible) return unqueue(card);
      if (card.discarded || card.requested) return;
      pending.add(card);
      schedule();
    },
    discard(card) {
      card.discarded = true;
      if (card.request) {
        card.request.card = undefined;
        card.request = undefined;
      }
      unqueue(card);
      release(card);
    },
  };
}
