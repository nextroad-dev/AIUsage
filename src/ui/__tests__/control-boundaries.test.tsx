import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import * as Reanimated from "react-native-reanimated";

import { Row, Section } from "@/components/section";
import { ThemedText } from "@/components/themed-text";
import { Field } from "@/ui/controls";
import { HeaderButton } from "@/ui/header-button";
import { PressableScale } from "@/ui/motion";
import { Notice, NoticeIcon } from "@/ui/notice";
import { ProviderIcon } from "@/ui/provider-icon";
import { RefreshButton } from "@/ui/refresh-button";
import { RowSkeleton } from "@/ui/skeleton";
import { SpecJsonField } from "@/ui/spec-json-field";
import { MultiChips, ToggleRow } from "@/ui/toggles";
import { WindowBar } from "@/ui/window-bar";

afterEach(() => jest.restoreAllMocks());

it("renders untitled sections with footnotes and static and destructive rows", async () => {
  const remove = jest.fn();
  await render(
    <Section footer="Stored locally">
      <Row title="Read only" value="Value" hint="Explanation" />
      <Row title="Remove" destructive onPress={remove} />
    </Section>,
  );
  expect(screen.getByText("Stored locally")).toBeTruthy();
  expect(screen.getByText("Value")).toBeTruthy();
  expect(screen.getByText("Explanation")).toBeTruthy();
  expect(screen.queryByText("›")).toBeNull();
  await fireEvent.press(screen.getByText("Remove"));
  expect(remove).toHaveBeenCalledTimes(1);
});

it("supports every text semantic and a default-size notice icon", async () => {
  await render(
    <>
      <ThemedText type="caption">Caption</ThemedText>
      <ThemedText type="link">Link</ThemedText>
      <ThemedText type="code">Code</ThemedText>
      <Notice color="red" bold>
        Warning
      </Notice>
      <NoticeIcon color="blue" />
      <ProviderIcon providerId="unknown-provider" />
    </>,
  );
  expect(screen.getByText("Caption")).toBeTruthy();
  expect(screen.getByText("Link")).toBeTruthy();
  expect(screen.getByText("Code")).toBeTruthy();
  expect(screen.getByText("Warning")).toBeTruthy();
  expect(screen.getByText("U")).toBeTruthy();
});

it("focuses and blurs ordinary and JSON fields with and without consumer callbacks", async () => {
  const focus = jest.fn();
  const blur = jest.fn();
  const change = jest.fn();
  await render(
    <>
      <Field label="Named" onFocus={focus} onBlur={blur} />
      <Field label="Plain" />
      <SpecJsonField
        label="JSON"
        value="{}"
        editable
        onChangeText={change}
        error="Invalid document"
      />
    </>,
  );
  for (const label of ["Named", "Plain", "JSON"]) {
    await fireEvent(screen.getByLabelText(label), "focus", {});
    await fireEvent(screen.getByLabelText(label), "blur", {});
  }
  expect(focus).toHaveBeenCalledTimes(1);
  expect(blur).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(screen.getByLabelText("JSON"), "{");
  expect(change).toHaveBeenCalledWith("{");
  expect(screen.getByText("Invalid document")).toBeTruthy();
});

it("forwards press gestures and retains press feedback when reduced motion is enabled", async () => {
  const down = jest.fn();
  const up = jest.fn();
  const view = await render(
    <PressableScale accessibilityRole="button" onPressIn={down} onPressOut={up}>
      <Text>Press</Text>
    </PressableScale>,
  );
  await fireEvent(screen.getByRole("button"), "pressIn", {});
  await fireEvent(screen.getByRole("button"), "pressOut", {});
  expect(down).toHaveBeenCalledTimes(1);
  expect(up).toHaveBeenCalledTimes(1);
  jest.spyOn(Reanimated, "useReducedMotion").mockReturnValue(true);
  await view.rerender(
    <PressableScale accessibilityRole="button">
      <Text>Press</Text>
    </PressableScale>,
  );
  await fireEvent(screen.getByRole("button"), "pressIn", {});
  await fireEvent(screen.getByRole("button"), "pressOut", {});
  expect(screen.getByText("Press")).toBeTruthy();
});

it("handles vertical switches and independent selected and unselected checkboxes", async () => {
  const toggle = jest.fn();
  const change = jest.fn();
  await render(
    <>
      <ToggleRow
        label="Notifications"
        hint="On this device"
        vertical
        value={false}
        onChange={toggle}
      />
      <MultiChips
        options={[
          { value: 1, label: "One" },
          { value: 2, label: "Two" },
          { value: 3, label: "Three" },
        ]}
        values={[1, 3]}
        onChange={change}
      />
    </>,
  );
  await fireEvent(screen.getByLabelText("Notifications"), "valueChange", true);
  expect(toggle).toHaveBeenCalledWith(true);
  await fireEvent.press(screen.getByRole("checkbox", { name: "One" }));
  expect(change).toHaveBeenLastCalledWith([3]);
  await fireEvent.press(screen.getByRole("checkbox", { name: "Two" }));
  expect(change).toHaveBeenLastCalledWith([1, 3, 2]);
});

it("offers header actions and busy refresh state with and without reduced motion", async () => {
  const open = jest.fn();
  const refresh = jest.fn();
  const view = await render(
    <>
      <HeaderButton icon="gearshape" label="Preferences" onPress={open} />
      <RefreshButton refreshing={false} onPress={refresh} />
    </>,
  );
  await fireEvent.press(screen.getByLabelText("Preferences"));
  await fireEvent.press(screen.getByLabelText("Refresh"));
  expect(open).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
  await view.rerender(<RefreshButton refreshing onPress={refresh} />);
  expect(
    screen.getByRole("button", { name: "Refresh", busy: true, disabled: true }),
  ).toBeTruthy();
  jest.spyOn(Reanimated, "useReducedMotion").mockReturnValue(true);
  await view.rerender(<RefreshButton refreshing onPress={refresh} />);
  expect(JSON.stringify(view.toJSON())).toContain("0.4");
});

it("renders default and value placeholders and suppresses animation with reduced motion", async () => {
  const view = await render(<RowSkeleton />);
  expect(screen.getByLabelText("Loading…").props.children).toHaveLength(3);
  await view.rerender(<RowSkeleton rows={5} leading value />);
  expect(screen.getByLabelText("Loading…").props.children).toHaveLength(5);
  jest.spyOn(Reanimated, "useReducedMotion").mockReturnValue(true);
  await view.rerender(<RowSkeleton rows={1} />);
  expect(screen.getByLabelText("Loading…").props.children).toHaveLength(1);
  await act(async () => view.unmount());
});

it("renders balances and bare bars without optional labels or remaining amounts", async () => {
  const view = await render(
    <WindowBar color="red" used="$12" label="balance" />,
  );
  expect(screen.getByText("balance $12")).toBeTruthy();
  await view.rerender(<WindowBar color="red" used="20%" fraction={0.2} />);
  expect(screen.getByText("used 20%")).toBeTruthy();
  expect(screen.queryByText(/Remaining/)).toBeNull();
  await view.rerender(
    <WindowBar color="red" used="" fraction={1.5} pace={-1} bare />,
  );
  expect(screen.queryByText(/used/)).toBeNull();
});
