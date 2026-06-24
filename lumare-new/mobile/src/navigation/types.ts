import type { BottomTabScreenProps } from "@react-navigation/bottom-tabs";
import type { StackScreenProps } from "@react-navigation/stack";

// Bottom tab params
export type TabParamList = {
  Home:    undefined;
  Markets: undefined;
  Intel:   undefined;
  Macro:   undefined;
  Profile: undefined;
};

// Root stack params (modals + push screens)
export type RootStackParamList = {
  Tabs:              undefined;
  AssetDetail:       { symbol: string };
  RiskWarRoom:       undefined;
  StrategyMarket:    undefined;
  Upgrade:           undefined;
  OrderTicket:       { symbol: string; prefillScore?: number; prefillDirection?: "long" | "short" };
  OptionDetail:      { contract: unknown };
  AlertCreate:       { symbol?: string };
  Settings:          undefined;
  LinkedAccounts:    undefined;
  TrackRecord:       undefined;
};

export type HomeScreenProps   = BottomTabScreenProps<TabParamList, "Home">;
export type MarketsScreenProps= BottomTabScreenProps<TabParamList, "Markets">;
export type IntelScreenProps  = BottomTabScreenProps<TabParamList, "Intel">;
export type MacroScreenProps  = BottomTabScreenProps<TabParamList, "Macro">;
export type ProfileScreenProps= BottomTabScreenProps<TabParamList, "Profile">;
export type AssetDetailProps  = StackScreenProps<RootStackParamList, "AssetDetail">;
export type OrderTicketProps  = StackScreenProps<RootStackParamList, "OrderTicket">;
