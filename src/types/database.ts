export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type CardFormat = 'basic' | 'multiple_choice' | 'cloze' | 'true_false';

export type Database = {
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      api_limits: {
        Row: {
          user_id: string
          generations_count: number
          last_generation_date: string | null
          tutor_consultations_count?: number
          tutor_ad_credits?: number
          last_tutor_date?: string | null
          tier: 'free' | 'pro' | 'vip'
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          bonus_credits: number
          welcome_generations: number
          current_period_end?: string | null
          subscription_status?: string | null
          guides_unlocked_this_month?: number
          guides_reset_at?: string
          shares_count_this_month?: number
          share_credits?: number
          imports_count_this_month?: number
          import_credits?: number
          share_import_reset_at?: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          user_id: string
          generations_count?: number
          last_generation_date?: string | null
          tutor_consultations_count?: number
          tutor_ad_credits?: number
          last_tutor_date?: string | null
          tier?: 'free' | 'pro' | 'vip'
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          bonus_credits?: number
          welcome_generations?: number
          current_period_end?: string | null
          subscription_status?: string | null
          guides_unlocked_this_month?: number
          guides_reset_at?: string
          shares_count_this_month?: number
          share_credits?: number
          imports_count_this_month?: number
          import_credits?: number
          share_import_reset_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          user_id?: string
          generations_count?: number
          last_generation_date?: string | null
          tutor_consultations_count?: number
          tutor_ad_credits?: number
          last_tutor_date?: string | null
          tier?: 'free' | 'pro' | 'vip'
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          bonus_credits?: number
          welcome_generations?: number
          current_period_end?: string | null
          subscription_status?: string | null
          guides_unlocked_this_month?: number
          guides_reset_at?: string
          shares_count_this_month?: number
          share_credits?: number
          imports_count_this_month?: number
          import_credits?: number
          share_import_reset_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      cards: {
        Row: {
          back: string
          card_type: string
          card_format?: CardFormat
          cardFormat?: CardFormat
          created_at: string
          deck_id: string
          difficulty: number
          due: string
          front: string
          id: string
          lapses: number
          last_review: string | null
          note_id: string | null
          notes?: string | null
          note_image_url?: string | null
          reps: number
          stability: number
          state: number
          updated_at: string
        }
        Insert: {
          back?: string
          card_type?: string
          card_format?: CardFormat
          cardFormat?: CardFormat
          created_at?: string
          deck_id: string
          difficulty?: number
          due?: string
          front?: string
          id?: string
          lapses?: number
          last_review?: string | null
          note_id?: string | null
          notes?: string | null
          note_image_url?: string | null
          reps?: number
          stability?: number
          state?: number
          updated_at?: string
        }
        Update: {
          back?: string
          card_type?: string
          card_format?: CardFormat
          cardFormat?: CardFormat
          created_at?: string
          deck_id?: string
          difficulty?: number
          due?: string
          front?: string
          id?: string
          lapses?: number
          last_review?: string | null
          note_id?: string | null
          notes?: string | null
          note_image_url?: string | null
          reps?: number
          stability?: number
          state?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cards_deck_id_fkey"
            columns: ["deck_id"]
            isOneToOne: false
            referencedRelation: "decks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cards_note_id_fkey"
            columns: ["note_id"]
            isOneToOne: false
            referencedRelation: "notes"
            referencedColumns: ["id"]
          },
        ]
      }
      deck_summaries: {
        Row: {
          deck_id: string
          user_id: string
          guide_data: Json
          updated_at: string
        }
        Insert: {
          deck_id: string
          user_id: string
          guide_data: Json
          updated_at?: string
        }
        Update: {
          deck_id?: string
          user_id?: string
          guide_data?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "deck_summaries_deck_id_fkey"
            columns: ["deck_id"]
            isOneToOne: true
            referencedRelation: "decks"
            referencedColumns: ["id"]
          },
        ]
      }
      device_limits: {
        Row: {
          device_id: string
          welcome_generations_used: number
          generations_count: number
          guides_unlocked_this_month: number
          shares_count_this_month?: number
          imports_count_this_month?: number
          reset_at: string
          last_seen_user_id: string | null
          updated_at: string
        }
        Insert: {
          device_id: string
          welcome_generations_used?: number
          generations_count?: number
          guides_unlocked_this_month?: number
          shares_count_this_month?: number
          imports_count_this_month?: number
          reset_at?: string
          last_seen_user_id?: string | null
          updated_at?: string
        }
        Update: {
          device_id?: string
          welcome_generations_used?: number
          generations_count?: number
          guides_unlocked_this_month?: number
          shares_count_this_month?: number
          imports_count_this_month?: number
          reset_at?: string
          last_seen_user_id?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      user_devices: {
        Row: {
          user_id: string
          device_id: string
          last_seen_at: string
        }
        Insert: {
          user_id: string
          device_id: string
          last_seen_at?: string
        }
        Update: {
          user_id?: string
          device_id?: string
          last_seen_at?: string
        }
        Relationships: []
      }
      decks: {
        Row: {
          color: string | null
          created_at: string
          description: string | null
          id: string
          is_collaborative: boolean
          is_folder: boolean
          is_public: boolean
          parent_id: string | null
          share_id: string | null
          summary_guide?: Json | null
          title: string
          updated_at: string
          user_id: string
        }
        Insert: {
          color?: string | null
          created_at?: string
          description?: string | null
          id?: string
          is_collaborative?: boolean
          is_folder?: boolean
          is_public?: boolean
          parent_id?: string | null
          share_id?: string | null
          summary_guide?: Json | null
          title: string
          updated_at?: string
          user_id?: string
        }
        Update: {
          color?: string | null
          created_at?: string
          description?: string | null
          id?: string
          is_collaborative?: boolean
          is_folder?: boolean
          is_public?: boolean
          parent_id?: string | null
          share_id?: string | null
          summary_guide?: Json | null
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "decks_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "decks"
            referencedColumns: ["id"]
          },
        ]
      }
      notes: {
        Row: {
          created_at: string
          deck_id: string
          fields: Json
          id: string
          note_type: string
          tags: string[]
          updated_at: string
        }
        Insert: {
          created_at?: string
          deck_id: string
          fields?: Json
          id?: string
          note_type?: string
          tags?: string[]
          updated_at?: string
        }
        Update: {
          created_at?: string
          deck_id?: string
          fields?: Json
          id?: string
          note_type?: string
          tags?: string[]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "notes_deck_id_fkey"
            columns: ["deck_id"]
            isOneToOne: false
            referencedRelation: "decks"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          current_streak: number
          email: string | null
          enable_fuzz: boolean | null
          full_name: string | null
          id: string
          last_study_date: string | null
          longest_streak: number
          maximum_interval: number | null
          request_retention: number | null
          updated_at: string
          username: string | null
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          current_streak?: number
          email?: string | null
          enable_fuzz?: boolean | null
          full_name?: string | null
          id: string
          last_study_date?: string | null
          longest_streak?: number
          maximum_interval?: number | null
          request_retention?: number | null
          updated_at?: string
          username?: string | null
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          current_streak?: number
          email?: string | null
          enable_fuzz?: boolean | null
          full_name?: string | null
          id?: string
          last_study_date?: string | null
          longest_streak?: number
          maximum_interval?: number | null
          request_retention?: number | null
          updated_at?: string
          username?: string | null
        }
        Relationships: []
      }
      reviews: {
        Row: {
          card_id: string
          created_at: string
          difficulty: number
          due: string
          id: string
          rating: number
          stability: number
          state: number
          user_id: string
        }
        Insert: {
          card_id: string
          created_at?: string
          difficulty: number
          due: string
          id?: string
          rating: number
          stability: number
          state: number
          user_id?: string
        }
        Update: {
          card_id?: string
          created_at?: string
          difficulty?: number
          due?: string
          id?: string
          rating?: number
          stability?: number
          state?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reviews_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      interactive_images: {
        Row: {
          boxes: Json
          created_at: string
          id: string
          image_url: string
          title: string
          user_id: string
        }
        Insert: {
          boxes?: Json
          created_at?: string
          id?: string
          image_url: string
          title: string
          user_id?: string
        }
        Update: {
          boxes?: Json
          created_at?: string
          id?: string
          image_url?: string
          title?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "interactive_images_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      unlock_deck_summary_with_ad: {
        Args: {
          p_user_id: string
          p_deck_id: string
        }
        Returns: Json
      }
      get_user_api_limits: {
        Args: {
          p_user_id: string
        }
        Returns: {
          user_id: string
          generations_count: number
          last_generation_date: string | null
          tier: string
          created_at: string
          updated_at: string
        }[]
      }
      record_api_generation: {
        Args: {
          p_user_id: string
          p_new_count: number
          p_date: string
        }
        Returns: void
      }
      check_api_limit: {
        Args: {
          p_user_id: string
        }
        Returns: Json
      }
      increment_api_generation: {
        Args: {
          p_user_id: string
        }
        Returns: Json
      }
      add_bonus_credit: {
        Args: {
          p_user_id: string
          p_amount?: number
        }
        Returns: Json
      }
      add_tutor_ad_credit: {
        Args: {
          p_user_id: string
          p_amount?: number
        }
        Returns: Json
      }
      get_deck_owner: {
        Args: {
          p_deck_id: string
        }
        Returns: string
      }
      get_user_decks_with_stats: {
        Args: {
          p_now?: string
          p_end_of_local_day?: string | null
        }
        Returns: {
          id: string
          user_id: string
          title: string
          description: string | null
          color: string | null
          is_public: boolean
          is_collaborative: boolean
          created_at: string
          updated_at: string
          parent_id: string | null
          is_folder: boolean
          share_id: string | null
          cards_count: number
          due_count: number
        }[]
      }
      redeem_promo_code: {
        Args: {
          p_code: string
          p_user_id: string
        }
        Returns: Json
      }
      import_shared_deck: {
        Args: {
          p_share_id: string
          p_target_user_id?: string | null
        }
        Returns: string
      }
      import_shared_deck_v2: {
        Args: {
          p_share_id: string
          p_target_user_id?: string | null
          p_device_id?: string | null
          p_is_admin_email?: boolean
          p_is_test_device?: boolean
        }
        Returns: Json
      }
      get_shared_deck_preview: {
        Args: {
          p_share_id: string
        }
        Returns: Json
      }
      get_share_import_quota: {
        Args: {
          p_user_id?: string | null
          p_device_id?: string | null
          p_is_admin_email?: boolean
          p_is_test_device?: boolean
        }
        Returns: Json
      }
      claim_share_import_ad_credit: {
        Args: {
          p_user_id: string
          p_action: string
          p_device_id?: string | null
          p_is_admin_email?: boolean
          p_is_test_device?: boolean
        }
        Returns: Json
      }
      activate_deck_share: {
        Args: {
          p_deck_id: string
          p_user_id?: string | null
          p_device_id?: string | null
          p_is_admin_email?: boolean
          p_is_test_device?: boolean
        }
        Returns: Json
      }
      revoke_deck_share: {
        Args: {
          p_deck_id: string
          p_user_id?: string | null
        }
        Returns: Json
      }
      set_user_tier: {
        Args: {
          p_user_id: string
          p_tier: string
          p_customer_id?: string | null
          p_subscription_id?: string | null
          p_current_period_end?: string | null
          p_subscription_status?: string | null
        }
        Returns: void
      }
      record_tutor_consultation: {
        Args: {
          p_user_id: string
        }
        Returns: Json
      }
      get_tutor_quota_status: {
        Args: {
          p_user_id: string
        }
        Returns: Json
      }
      record_daily_study: {
        Args: {
          p_study_date: string
        }
        Returns: {
          current_streak: number
          longest_streak: number
          last_study_date: string | null
        }
      }
      downgrade_user_by_stripe: {
        Args: {
          p_subscription_id?: string | null
          p_customer_id?: string | null
          p_subscription_status?: string | null
        }
        Returns: void
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export interface AtlasBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  note?: string;
  due_date?: string;
  stability?: number;
  difficulty?: number;
  reps?: number;
  state?: number;
  lapses?: number;
  last_review?: string;
}

export type InteractiveImageRow = Database['public']['Tables']['interactive_images']['Row'];
export type InteractiveImageInsert = Database['public']['Tables']['interactive_images']['Insert'];
export type InteractiveImageUpdate = Database['public']['Tables']['interactive_images']['Update'];
