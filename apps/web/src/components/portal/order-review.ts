"use client";

import { useLayoutEffect, useRef, useState } from "react";

// The server review ("preview") of the order that a ticket shows. An answer belongs to the values
// that asked for it: a change of the order drops the answer and abandons an open request, so
// Confirm can only send what the ticket shows. A late answer or failure of an abandoned request
// changes nothing, and the ticket can ask again at once.

type Asked<Preview> = Readonly<{
  key: string;
  loading: boolean;
  /** Stays while the same order is reviewed again, so the reasons of a refusal stay readable. */
  review: Preview | null;
}>;

/** `loading` is true only for the shown order: it says nothing about a send that is on its way. */
export const useOrderReview = <Order, Preview>(
  order: Order,
  request: (order: Order) => Promise<Preview>,
  onError: (failure: unknown) => void
) => {
  const key = JSON.stringify(order);
  const [asked, setAsked] = useState<Asked<Preview> | null>(null);
  // Checked in every render, also in the one between a change and the effect below.
  const current = asked?.key === key ? asked : null;
  // The request whose answer still counts.
  const open = useRef<Asked<Preview> | null>(null);

  // When the values go away (a change, or the ticket closes), forget their answer: a change back
  // needs a new review. A layout effect ends before the next press, so it cannot abandon the
  // request of that press.
  useLayoutEffect(
    () => () => {
      open.current = null;
      setAsked((now) => (now?.key === key ? null : now));
    },
    [key]
  );

  /** Back, or the order was sent. Also abandons an open request. */
  const clear = () => {
    open.current = null;
    setAsked(null);
  };

  const ask = async () => {
    const mine: Asked<Preview> = {
      key,
      loading: true,
      review: current?.review ?? null,
    };
    open.current = mine;
    setAsked(mine);
    try {
      const review = await request(order);
      if (open.current === mine) setAsked({ key, loading: false, review });
    } catch (failure) {
      if (open.current !== mine) return;
      setAsked({ ...mine, loading: false });
      onError(failure);
    }
  };

  return {
    ask,
    clear,
    loading: current?.loading ?? false,
    review: current?.review ?? null,
  };
};
