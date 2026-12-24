"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CupLive, useCupSwitch } from "@/cup/cup-live";
import { CupStill } from "@/cup/cup-still";
import { PICTURE_ASPECT, pictureOver } from "@/cup/frame";
import type { CupPhoto } from "@/cup/photos";
import type { ViewName } from "@/cup/scene";
import { firstChoices, MAX_QTY, unitWithExtras } from "@/lib/basket";
import { carried, ownLabels } from "@/lib/constraints";
import { choiceSwatch, drinkTint, groupAspect, resolveDrinkVisual, type DrinkAspect } from "@/lib/drink-visuals";
import { amountLabel, formatPence, plusPence } from "@/lib/format";
import { closed, opened as backCloses } from "@/lib/history-back";
import { ALLERGEN_KEY, useI18n } from "@/lib/i18n";
import { refs, secondaryZh, useMenuNames } from "@/lib/menu-languages";
import { useLocal } from "@/lib/storage";
import { ALLERGENS, type Addon, type Menu, type MenuItem } from "@/lib/types";
import { prefersStill } from "@/lib/use-media";
import { useConstraintGroups } from "@/lib/use-shop";
import { Roll } from "@/stageshow/kit/motion/Roll";
import { useReducedMotion } from "@/stageshow/kit/reduced-motion";
import { CupSwitch } from "./cup-switch";
import { Button, CloseIcon, MinusIcon, Notice, PlusIcon, QtyButton } from "./ui";

/** Where the cup is looked at from while a part of it is being chosen. */
const VIEW_OF: Record<DrinkAspect, ViewName> = { size: "whole", sugar: "sugar", ice: "ice", toppings: "toppings" };
/** How long the cup is looked at closely after a choice, before it is seen whole again. */
const LOOK_FOR = 2400;
/** The lid going back on, before the studio leaves. */
const SEAL_FOR = 420;
/** The step for the shop's extras, after the drink's own groups. */
const EXTRAS = "extras";
/** How far under the deck's top a group's top must be to count as the one in view: under the strip. */
const UNDER_STRIP = 96;

/** The card's cup travelling to the stage, and the live cup settling in under it, before the picture goes. */
const FLY_FOR = 560;
const SETTLE_FOR = 340;
const FADE_FOR = 180;
/** If the live cup has not drawn by now, the picture stops standing in for it. */
const GIVE_UP_AFTER = 4000;

type Step = { id: string; name: string; aspect: DrinkAspect | null; value: string };

/** Where the cup was on the menu when its drink was chosen, and what the card showed of it: its studio photo (DAN-127), or its picture if one had been drawn. */
export type CupFrom = { rect: DOMRect; picture: HTMLCanvasElement | null; photo: CupPhoto | null };

/** A moment from now: until then the strip keeps the cell it was given, while the deck scrolls to its group. */
const fromNow = (ms: number) => Date.now() + ms;

/**
 * A drink, built (DAN-120). The whole screen is given to it: its cup stays in
 * view the whole time, above the choices on a phone and beside them on a
 * wider screen, and changes as each choice is made. A strip says what is in
 * the cup so far, one cell to a group of choices; a cell tapped brings its
 * group into view. The cup is looked at closely for a moment after a choice
 * (the syrup, the ice from above with the lid off, the toppings as they drop
 * in) and is then seen whole again.
 *
 * Opened from a card on the menu (`from`), the card's cup travels to the
 * stage as the paper comes up, and the live cup takes over where it lands.
 *
 * What it asks and answers is the item sheet's (`DishChooser`), and so is how
 * it looks: one of each "choose one" group, any of each "choose any" group,
 * the shop's extras, how many. Each choice says what it adds to the price and
 * the allergens it brings before it is chosen; the allergens of the drink as
 * built are said by the button, where the price is. That price has the extras
 * in it, and is left out where one of them is a percentage; the phone's Back
 * closes the studio, and the customer stays on the menu (DAN-211, text 30).
 */
export function DrinkStudio({
  item,
  menu,
  dishAddons,
  canAdd = true,
  from = null,
  onLanded,
  onAdd,
  onClose,
}: {
  item: MenuItem;
  menu?: Menu;
  /** The shop's extras for this drink, for online orders. */
  dishAddons: Addon[];
  /** False for a drink sold out, or a shop not taking orders now: it can be looked at, not added. */
  canAdd?: boolean;
  /** The cup on the menu this was opened from: it travels to the stage. */
  from?: CupFrom | null;
  /** The travelling cup has reached the stage. */
  onLanded?: () => void;
  onAdd: (choice: { options: string[]; addons: string[]; qty: number }) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const constraintGroups = useConstraintGroups();
  const still = useReducedMotion();
  const dialog = useRef<HTMLDialogElement>(null);
  const paper = useRef<HTMLFormElement>(null);
  const deck = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const home = useRef(0);
  const quietUntil = useRef(0);
  const sent = useRef(false);
  const traveller = useRef<HTMLDivElement>(null);
  const travelling = useRef<HTMLCanvasElement>(null);
  const start = useRef({ from, onLanded });
  // The card's cup on its way ("flying"), standing in for the live cup ("landed"), going ("leaving"), or not there.
  const [flight, setFlight] = useState<"flying" | "landed" | "leaving" | "none">(() => (from && !prefersStill() ? "flying" : "none"));
  const [flew] = useState(flight === "flying");
  const [liveNow, setLiveNow] = useState(false);
  const pictured = Boolean(from?.photo ?? from?.picture);
  // With 3D turned off no live cup comes to take over from the photo: the photo is the cup.
  const { threeD } = useLocal();
  const photoStays = !threeD && Boolean(from?.photo);
  const [options, setOptions] = useState<string[]>(() => firstChoices(item));
  // The ones the shop ticks to begin with. A required one is not the customer's to tick.
  const [addons, setAddons] = useState<string[]>(() => dishAddons.filter((addon) => addon.auto && !addon.required).map((addon) => addon.id));
  const [qty, setQty] = useState(1);
  // The price rolls only once the studio is open: a roll measures its text when it first appears.
  const [opened, setOpened] = useState(false);
  // What part of the cup is being looked at closely, if any.
  const [near, setNear] = useState<DrinkAspect | null>(null);
  const [pill, setPill] = useState<{ x: number; width: number } | null>(null);
  const groups = useMemo(() => item.options ?? [], [item.options]);
  const [active, setActive] = useState<string | null>(() => groups[0]?.id ?? (dishAddons.length ? EXTRAS : null));

  // In the language the guest reads (DAN-137), where the shop published one.
  const named = useMenuNames();
  const shown = named(item.nameEn, item.nameZh, refs.item(item.id));
  const name = shown.primary;
  const look = useMemo(() => resolveDrinkVisual(item, options), [item, options]);
  const switchable = useCupSwitch(look);
  const aspects = useMemo(() => new Map(groups.map((group) => [group.id, groupAspect(item, group)])), [item, groups]);
  const parts = (menu?.items ?? []).filter((entry) => item.includes.some((include) => include.number === entry.number));
  // The allergens of the drink as built: its own, and those its choices bring.
  const chosen = groups.flatMap((group) => group.choices).filter((choice) => options.includes(choice.id));
  const allergens = ALLERGENS.filter((allergen) => item.allergens.includes(allergen) || chosen.some((choice) => choice.allergens.includes(allergen)));
  // With its extras, as the bill will have it. None where one of them is a percentage.
  const unit = unitWithExtras(chosen.reduce((sum, choice) => sum + choice.pricePence, item.pricePence), dishAddons, addons);

  const several = (names: string[]) => (names.length === 0 ? t("studioNone") : names.length === 1 ? names[0] : t("studioChosen").replace("{n}", String(names.length)));
  const steps: Step[] = groups.map((group) => ({
    id: group.id,
    name: named(group.nameEn, group.nameZh, refs.option(item.id, group.id)).primary,
    aspect: aspects.get(group.id) ?? null,
    value: several(group.choices.filter((choice) => options.includes(choice.id)).map((choice) => named(choice.nameEn, choice.nameZh, refs.choice(item.id, group.id, choice.id)).primary)),
  }));
  if (dishAddons.length > 0) {
    const taken = dishAddons.filter((addon) => addon.required || addons.includes(addon.id));
    steps.push({ id: EXTRAS, name: t("addOns"), aspect: null, value: several(taken.map((addon) => named(addon.nameEn, addon.nameZh, refs.addon(addon.id)).primary)) });
  }
  const stepIds = steps.map((step) => step.id).join(" ");

  /** Closes the studio the way it came: the paper sinks away, and then the dialog closes, which tells the menu. */
  const leave = useCallback(() => {
    const el = dialog.current;
    if (!el || !el.open || el.dataset.closing) return;
    if (prefersStill()) return el.close();
    el.dataset.closing = "true";
    // A cup still on its way, or standing in, goes: what leaves with the paper is the stage's own.
    setFlight("none");
    let timer = 0;
    const done = () => {
      window.clearTimeout(timer);
      el.removeEventListener("animationend", ended);
      if (el.open) el.close();
    };
    const ended = (event: AnimationEvent) => {
      if (event.target === paper.current) done();
    };
    el.addEventListener("animationend", ended);
    // Should the animation not run, it still closes.
    timer = window.setTimeout(done, 400);
  }, []);
  // The phone's Back closes it, as its button does (DAN-211, text 30).
  useEffect(() => backCloses("dish", leave), [leave]);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    const frame = window.requestAnimationFrame(() => setOpened(true));

    // The card's cup travels to where the live cup will stand. The paper is still moving, so that place is
    // worked out from the layout, which does not move, and not from where things are on the screen.
    const mover = traveller.current;
    const host = paper.current?.querySelector<HTMLElement>(".studio__cup");
    const source = start.current.from;
    let run: Animation | null = null;
    if (mover && host && source) {
      const stage = host.offsetParent as HTMLElement | null;
      const box = { width: host.offsetWidth, height: host.offsetHeight };
      const flat = Math.min(box.height, box.width / PICTURE_ASPECT);
      // A photo and a drawn picture are laid where the live cup will be; the flat cup is laid as the stage's own flat cup is.
      const over = source.photo
        ? pictureOver(box, source.photo.size)
        : source.picture
          ? pictureOver(box, mover.dataset.size as "small" | "regular" | "large")
          : { x: (box.width - flat * PICTURE_ASPECT) / 2, y: (box.height - flat) / 2, width: flat * PICTURE_ASPECT, height: flat };
      const left = host.offsetLeft + (stage?.offsetLeft ?? 0) + over.x;
      const top = host.offsetTop + (stage?.offsetTop ?? 0) + over.y;
      Object.assign(mover.style, { left: `${left}px`, top: `${top}px`, width: `${over.width}px`, height: `${over.height}px` });
      const copy = travelling.current;
      if (!source.photo && source.picture && copy) {
        copy.width = source.picture.width;
        copy.height = source.picture.height;
        copy.getContext("2d")?.drawImage(source.picture, 0, 0);
      }
      const dx = source.rect.left + source.rect.width / 2 - (left + over.width / 2);
      const dy = source.rect.top + source.rect.height / 2 - (top + over.height / 2);
      run = mover.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${source.rect.width / over.width})` }, { transform: "none" }], { duration: FLY_FOR, easing: "cubic-bezier(0.45, 0, 0.1, 1)", fill: "backwards" });
      run.finished
        .then(() => {
          // A flat cup has the stage's own flat cup under it already: it goes at once.
          setFlight((now) => (now === "flying" ? (source.photo || source.picture ? "landed" : "none") : now));
          start.current.onLanded?.();
        })
        .catch(() => undefined);
    }
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(home.current);
      run?.cancel();
    };
  }, []);

  // Landed, the picture waits for the live cup to be drawn under it, lets it settle, and goes. Where no live cup comes, it gives way to the stage's own stand-in.
  useEffect(() => {
    if (flight !== "landed") return;
    const timer = window.setTimeout(() => setFlight("leaving"), liveNow || photoStays ? SETTLE_FOR : GIVE_UP_AFTER);
    return () => window.clearTimeout(timer);
  }, [flight, liveNow, photoStays]);

  useEffect(() => {
    if (flight !== "leaving") return;
    const timer = window.setTimeout(() => setFlight("none"), FADE_FOR);
    return () => window.clearTimeout(timer);
  }, [flight]);

  // Which group is in view: the last whose top has passed under the strip, or the last of all at the foot of the deck.
  useEffect(() => {
    const el = deck.current;
    if (!el) return;
    const ids = stepIds.split(" ").filter(Boolean);
    let frame = 0;
    const lookNow = () => {
      frame = 0;
      if (Date.now() < quietUntil.current) return;
      const top = el.getBoundingClientRect().top;
      let current = ids[0] ?? null;
      for (const id of ids) {
        const section = el.querySelector<HTMLElement>(`[data-step-of="${id}"]`);
        if (section && section.getBoundingClientRect().top - top <= UNDER_STRIP) current = id;
      }
      if (el.scrollTop > 4 && el.scrollTop + el.clientHeight >= el.scrollHeight - 4) current = ids.at(-1) ?? current;
      setActive(current);
    };
    const scrolled = () => {
      if (!frame) frame = window.requestAnimationFrame(lookNow);
    };
    el.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      el.removeEventListener("scroll", scrolled);
      window.cancelAnimationFrame(frame);
    };
  }, [stepIds]);

  // The strip's highlight sits under the cell of the group in view, and the strip scrolls to keep that cell in sight.
  useLayoutEffect(() => {
    const container = row.current;
    const place = () => {
      const cell = container?.querySelector<HTMLElement>(`[data-step="${active}"]`);
      if (!container || !cell) return;
      setPill({ x: cell.offsetLeft, width: cell.offsetWidth });
      container.scrollTo({ left: cell.offsetLeft - (container.clientWidth - cell.offsetWidth) / 2, behavior: prefersStill() ? "auto" : "smooth" });
    };
    place();
    // Cell widths change once the typeface has loaded, and as their words do.
    void document.fonts?.ready.then(place);
    const resized = new ResizeObserver(place);
    if (container) resized.observe(container);
    return () => resized.disconnect();
  }, [active, locale, options, addons]);

  /** Looks closely at a part of the cup for a moment. With reduced motion the cup is always seen whole. */
  const attend = (aspect: DrinkAspect | null) => {
    window.clearTimeout(home.current);
    if (still || !aspect || VIEW_OF[aspect] === "whole") return setNear(null);
    setNear(aspect);
    home.current = window.setTimeout(() => setNear(null), LOOK_FOR);
  };

  /** A choice made: the strip lights its group, without waiting for the deck to be scrolled. */
  const touched = (id: string) => {
    setActive(id);
    quietUntil.current = fromNow(300);
    attend(aspects.get(id) ?? null);
  };

  const pick = (groupId: string, choiceId: string, one: boolean) => {
    const group = groups.find((entry) => entry.id === groupId);
    if (!group) return;
    touched(groupId);
    // A cup changed while its picture still stands in for it: the picture goes, so the change is seen.
    if (flight !== "none") setFlight("none");
    const others = options.filter((id) => !group.choices.some((choice) => choice.id === id));
    if (one) return setOptions([...others, choiceId]);
    setOptions(options.includes(choiceId) ? options.filter((id) => id !== choiceId) : [...options, choiceId]);
  };

  const go = (step: Step) => {
    setActive(step.id);
    quietUntil.current = fromNow(900);
    deck.current?.querySelector(`[data-step-of="${step.id}"]`)?.scrollIntoView({ behavior: prefersStill() ? "auto" : "smooth", block: "start" });
    attend(step.aspect);
  };

  const choice = "choice flex min-h-[3.25rem] items-center gap-3 px-3.5 py-2";

  return (
    <dialog
      ref={dialog}
      className="studio"
      aria-label={`${item.number} ${name}`}
      onClose={() => {
        closed("dish");
        onClose();
      }}
      onCancel={(event) => {
        // Escape, or the phone's back gesture: the same way out as the close button.
        event.preventDefault();
        leave();
      }}
      data-testid="dish-chooser"
      data-studio
      style={{ "--drink": drinkTint(look) } as React.CSSProperties}
    >
      {flight !== "none" ? (
        <div ref={traveller} className="studio__traveller" data-size={look.size} data-leaving={flight === "leaving" || undefined} aria-hidden>
          {from?.photo ? (
            // The card's own file, already fetched, is under the larger one until that has come.
            // eslint-disable-next-line @next/next/no-img-element -- the site's own file, made the right size already
            <img src={from.photo.large} srcSet={from.photo.srcSet} sizes="(min-width: 640px) 360px, 220px" alt="" className="block size-full bg-cover" style={{ backgroundImage: `url("${from.photo.small}")` }} />
          ) : pictured ? (
            <canvas ref={travelling} className="block size-full" />
          ) : (
            <CupStill look={look} className="block size-full" />
          )}
        </div>
      ) : null}
      <form
        ref={paper}
        method="dialog"
        className="studio__paper"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canAdd) return leave();
          if (sent.current) return;
          sent.current = true;
          onAdd({ options, addons, qty });
          window.clearTimeout(home.current);
          // A cup left open has its lid put back before it goes.
          if (near && !still) {
            setNear(null);
            window.setTimeout(leave, SEAL_FOR);
          } else leave();
        }}
      >
        <button type="button" aria-label={t("close")} className="studio__close press grid size-control cursor-pointer place-items-center rounded-full bg-card text-ink shadow-knob" onClick={leave}>
          <CloseIcon />
        </button>

        <div className="studio__stage">
          {/* Its number and name: one short row on a phone, so the cup has the room; set large on a wider screen. */}
          <header className="studio__title">
            <span className="studio__number grid h-8 min-w-8 place-items-center rounded-small bg-card px-2.5 font-display text-base tabular-nums text-accent-ink">{item.number}</span>
            <div className="min-w-0">
              <h2 className="studio__name font-display" lang={shown.lang}>
                {name}
              </h2>
              {shown.secondary ? <p className={`studio__second ${secondaryZh(shown)} text-ink-soft`}>{shown.secondary}</p> : null}
            </div>
          </header>
          <CupLive
            className={`studio__cup ${flight === "flying" ? "studio__cup--held" : ""}`}
            look={look}
            view={near ? VIEW_OF[near] : "whole"}
            sealed={near !== "ice" && near !== "toppings"}
            turnIn={!flew}
            standIn={!pictured || flight === "none" || flight === "leaving"}
            onLive={() => setLiveNow(true)}
            label={name}
          />
          {switchable ? <CupSwitch /> : null}
        </div>

        <div ref={deck} className="studio__deck">
          {steps.length > 0 ? (
            <nav className="studio__strip" aria-label={t("studioRecipe")} data-testid="studio-recipe">
              <div ref={row} className="studio__cells no-scrollbar relative flex gap-1 overflow-x-auto">
                {pill ? <span aria-hidden className="tab-pill absolute top-0 left-0 h-full rounded-tile bg-accent-tint" style={{ width: pill.width, transform: `translateX(${pill.x}px)` }} /> : null}
                {steps.map((step) => (
                  <button
                    key={step.id}
                    type="button"
                    data-step={step.id}
                    aria-current={step.id === active ? "step" : undefined}
                    className="press relative z-10 min-w-[5.25rem] shrink-0 cursor-pointer rounded-tile px-3.5 py-2 text-left"
                    onClick={() => go(step)}
                  >
                    <span className={`block type-label transition-colors duration-200 ${step.id === active ? "text-accent-ink" : "text-ink-soft"}`}>{step.name}</span>
                    <span className="block max-w-[9.5rem] truncate font-display text-[0.98rem] leading-snug" data-testid={`recipe-${step.id}`}>
                      {step.value}
                    </span>
                  </button>
                ))}
              </div>
            </nav>
          ) : null}

          <div className="mx-auto w-full max-w-[44rem] space-y-6 px-5 pt-4 pb-6">
            {item.descriptionEn || parts.length > 0 || ownLabels(carried(item), constraintGroups, locale).length > 0 ? (
              <div>
                {item.descriptionEn ? <p className="type-lede text-ink-soft">{item.descriptionEn}</p> : null}
                {parts.length ? (
                  <p className="mt-2 type-hint text-ink-soft">
                    {t("setIncludes")}: {parts.map((part) => named(part.nameEn, part.nameZh, refs.item(part.id)).primary).join(", ")}
                  </p>
                ) : null}
                {ownLabels(carried(item), constraintGroups, locale).map((group) => (
                  <p key={group.id} className="mt-2 type-hint font-medium text-accent-ink">
                    {group.name}: {group.names.join(" · ")}
                  </p>
                ))}
              </div>
            ) : null}

            {groups.map((group) => {
              const groupName = named(group.nameEn, group.nameZh, refs.option(item.id, group.id));
              // The colour each puts in the cup. Before its words, it needs a little more room.
              const swatches = group.choices.map((option) => choiceSwatch(item, option));
              return (
                <fieldset key={group.id} className="studio__step" data-step-of={group.id} data-testid={`group-${group.id}`} disabled={!canAdd}>
                  <legend className="flex w-full items-baseline justify-between gap-2">
                    <span className="type-sub">
                      <span lang={groupName.lang}>{groupName.primary}</span>
                      {groupName.secondary ? <span className={`ml-2 ${secondaryZh(groupName)} text-sm font-normal text-ink-soft`}>{groupName.secondary}</span> : null}
                    </span>
                    <span className="shrink-0 type-hint text-ink-soft">{t(group.kind === "one" ? "chooseOne" : "chooseAny")}</span>
                  </legend>
                  {/* Side by side where they fit, one to a row on a narrow phone. */}
                  <div className={`mt-2 grid choice-track gap-1 ${swatches.some(Boolean) ? "grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))]" : "grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))]"}`}>
                    {group.choices.map((option, index) => {
                      const optionName = named(option.nameEn, option.nameZh, refs.choice(item.id, group.id, option.id));
                      const swatch = swatches[index];
                      return (
                        <label key={option.id} className={choice}>
                          {swatch ? <span aria-hidden className="size-4 shrink-0 rounded-full ring-1 ring-ink/15" style={{ backgroundColor: swatch }} /> : null}
                          <span className={`min-w-0 flex-1 leading-tight ${group.kind === "one" && group.choices.length < 4 && !swatch ? "text-center" : ""}`}>
                            <span className="block font-medium" lang={optionName.lang}>
                              {optionName.primary}
                            </span>
                            {optionName.secondary ? <span className={`block ${secondaryZh(optionName)} type-hint text-ink-soft`}>{optionName.secondary}</span> : null}
                            {/* Said before it is chosen: a choice can bring an allergen the drink does not have. */}
                            {option.allergens.length > 0 ? (
                              <span className="mt-0.5 block text-[0.8125rem] leading-snug text-ink-soft" data-testid={`choice-allergens-${option.id}`}>
                                {t("allergens")}: {option.allergens.map((allergen) => t(ALLERGEN_KEY[allergen])).join(" · ")}
                              </span>
                            ) : null}
                            {ownLabels(carried(option), constraintGroups, locale).map((carriedGroup) => (
                              <span key={carriedGroup.id} className="mt-0.5 block text-[0.8125rem] leading-snug font-medium text-accent-ink" data-testid={`choice-constraints-${option.id}`}>
                                {carriedGroup.name}: {carriedGroup.names.join(" · ")}
                              </span>
                            ))}
                            {/* What it adds, under its name, so two side by side never squeeze it. */}
                            {option.pricePence !== 0 ? <span className="mt-0.5 block font-display text-[0.9375rem]">{plusPence(option.pricePence)}</span> : null}
                          </span>
                          <input
                            type={group.kind === "one" ? "radio" : "checkbox"}
                            name={`${item.id}-${group.id}`}
                            className={group.kind === "one" ? "choice-whole" : undefined}
                            checked={options.includes(option.id)}
                            onChange={() => pick(group.id, option.id, group.kind === "one")}
                            data-testid={`choice-${option.id}`}
                          />
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              );
            })}

            {dishAddons.length > 0 ? (
              <fieldset className="studio__step" data-step-of={EXTRAS} data-testid="chooser-addons" disabled={!canAdd}>
                <legend className="type-sub">{t("addOns")}</legend>
                <div className="mt-2 grid choice-track gap-1">
                  {dishAddons.map((addon) => {
                    const addonName = named(addon.nameEn, addon.nameZh, refs.addon(addon.id));
                    return (
                      <label key={addon.id} className={choice}>
                        <span className="min-w-0 flex-1 leading-tight">
                          <span className="block font-medium" lang={addonName.lang}>
                            {addonName.primary}
                          </span>
                          {addonName.secondary ? <span className={`block ${secondaryZh(addonName)} type-hint text-ink-soft`}>{addonName.secondary}</span> : null}
                          {addon.required ? <span className="block type-hint text-ink-soft">{t("included")}</span> : null}
                        </span>
                        <span className="shrink-0 font-display text-[0.9375rem]">{amountLabel(addon)}</span>
                        <input
                          type="checkbox"
                          checked={addon.required || addons.includes(addon.id)}
                          disabled={addon.required}
                          onChange={() => {
                            touched(EXTRAS);
                            setAddons(addons.includes(addon.id) ? addons.filter((id) => id !== addon.id) : [...addons, addon.id]);
                          }}
                          data-testid={`addon-${addon.id}`}
                        />
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            ) : null}
          </div>
        </div>

        <div className="studio__foot">
          <div className="mx-auto w-full max-w-[44rem]">
            {/* The drink as built: what it contains is said here, where it is added. */}
            <p className="mb-2 px-1 type-hint text-ink-soft" aria-live="polite" data-testid="chooser-allergens">
              {allergens.length > 0 ? (
                <>
                  <span className="type-label">{t("allergens")}</span> <span className="text-ink">{allergens.map((allergen) => t(ALLERGEN_KEY[allergen])).join(" · ")}</span>
                </>
              ) : (
                t("noAllergens")
              )}
            </p>
            {canAdd ? (
              <div className="flex items-center gap-3">
                <span className="flex items-center gap-1.5">
                  <QtyButton label={t("remove")} disabled={qty <= 1} onClick={() => setQty(Math.max(1, qty - 1))}>
                    <MinusIcon />
                  </QtyButton>
                  <span className="w-8 text-center font-display text-xl tabular-nums" aria-live="polite" data-testid="chooser-qty">
                    {qty}
                  </span>
                  <QtyButton label={t("add")} tone="accent" disabled={qty >= MAX_QTY} onClick={() => setQty(Math.min(MAX_QTY, qty + 1))}>
                    <PlusIcon />
                  </QtyButton>
                </span>
                <Button type="submit" variant="accent" className={`min-w-0 flex-1 text-base whitespace-nowrap ${unit === null ? "" : "justify-between"}`} data-testid="chooser-add">
                  {/* On a narrow phone the short word, so the price is never cut off. */}
                  <span className="min-[360px]:hidden">{t("add")}</span>
                  <span className="hidden min-[360px]:inline">{t("addToOrder")}</span>
                  {unit === null ? null : (
                    <span className="tabular-nums" data-testid="chooser-add-price">
                      {opened ? <Roll>{formatPence(unit * qty)}</Roll> : formatPence(unit * qty)}
                    </span>
                  )}
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <Notice className="flex-1">{item.soldOut ? t("soldOut") : t("orderingClosed")}</Notice>
                <Button type="button" variant="line" onClick={leave}>
                  {t("close")}
                </Button>
              </div>
            )}
          </div>
        </div>
      </form>
    </dialog>
  );
}
