/**
 * Supabase Database types — keep in sync with supabase/migrations/.
 * Regenerate via `supabase gen types typescript` when schema changes.
 */
export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export interface Database {
  public: {
    Tables: {
      regions: {
        Row: {
          id: string;
          code: string;
          name: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          code: string;
          name: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          code?: string;
          name?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      fuel_types: {
        Row: {
          id: string;
          code: string;
          name: string;
          sort_order: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          code: string;
          name: string;
          sort_order?: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          code?: string;
          name?: string;
          sort_order?: number;
          created_at?: string;
        };
        Relationships: [];
      };
      oil_companies: {
        Row: {
          id: string;
          name: string;
          slug: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          slug: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          slug?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      fuel_price_bulletins: {
        Row: {
          id: string;
          bulletin_date: string;
          source_pdf_url: string | null;
          source_urls: Record<string, string>;
          notes: string | null;
          data_freshness_days: number | null;
          last_loaded_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          bulletin_date: string;
          source_pdf_url?: string | null;
          source_urls?: Record<string, string>;
          notes?: string | null;
          data_freshness_days?: number | null;
          last_loaded_at?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          bulletin_date?: string;
          source_pdf_url?: string | null;
          source_urls?: Record<string, string>;
          notes?: string | null;
          data_freshness_days?: number | null;
          last_loaded_at?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      fuel_prices: {
        Row: {
          id: string;
          bulletin_id: string;
          region_id: string;
          oil_company_id: string;
          fuel_type_id: string;
          price_per_liter: number;
          area_name: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          bulletin_id: string;
          region_id: string;
          oil_company_id: string;
          fuel_type_id: string;
          price_per_liter: number;
          area_name?: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          bulletin_id?: string;
          region_id?: string;
          oil_company_id?: string;
          fuel_type_id?: string;
          price_per_liter?: number;
          area_name?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      vehicle_catalog: {
        Row: {
          id: string;
          brand: string;
          model: string;
          year: number | null;
          fuel_type_id: string | null;
          fuel_efficiency_km_per_liter: number | null;
          source_url?: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          brand: string;
          model: string;
          year: number | null;
          fuel_type_id: string | null;
          fuel_efficiency_km_per_liter: number | null;
          source_url?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          brand?: string;
          model?: string;
          year?: number | null;
          fuel_type_id?: string | null;
          fuel_efficiency_km_per_liter?: number | null;
          source_url?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      vehicles: {
        Row: {
          id: string;
          user_id: string | null;
          catalog_id: string | null;
          brand: string;
          model: string;
          year: number;
          fuel_type_id: string;
          fuel_efficiency_km_per_liter: number;
          nickname: string | null;
          last_refill_price: number | null;
          last_refill_at: string | null;
          archived_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          catalog_id?: string | null;
          brand: string;
          model: string;
          year: number;
          fuel_type_id: string;
          fuel_efficiency_km_per_liter: number;
          nickname?: string | null;
          last_refill_price?: number | null;
          last_refill_at?: string | null;
          archived_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          catalog_id?: string | null;
          brand?: string;
          model?: string;
          year?: number;
          fuel_type_id?: string;
          fuel_efficiency_km_per_liter?: number;
          nickname?: string | null;
          last_refill_price?: number | null;
          last_refill_at?: string | null;
          archived_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      profiles: {
        Row: {
          id: string;
          role: 'user' | 'developer' | 'admin';
          full_name: string | null;
          email: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          role?: 'user' | 'developer' | 'admin';
          full_name?: string | null;
          email?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          role?: 'user' | 'developer' | 'admin';
          full_name?: string | null;
          email?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      vehicle_shares: {
        Row: {
          "ShareID": string;
          "vehicleID": string;
          shared_by: string;
          shared_with: string;
          role: string;
          created_at: string;
          revoked: boolean;
        };
        Insert: {
          "ShareID"?: string;
          "vehicleID": string;
          shared_by: string;
          shared_with: string;
          role: string;
          created_at?: string;
          revoked?: boolean;
        };
        Update: {
          "ShareID"?: string;
          "vehicleID"?: string;
          shared_by?: string;
          shared_with?: string;
          role?: string;
          created_at?: string;
          revoked?: boolean;
        };
        Relationships: [];
      };
      transport_modes: {
        Row: {
          id: string;
          code: string;
          name: string;
          description: string | null;
          sort_order: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          code: string;
          name: string;
          description?: string | null;
          sort_order?: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          code?: string;
          name?: string;
          description?: string | null;
          sort_order?: number;
          created_at?: string;
        };
        Relationships: [];
      };
      trip_records: {
        Row: {
          id: string;
          user_id: string;
          vehicle_id: string | null;
          distance_km: number;
          origin_label: string | null;
          destination_label: string | null;
          mcda_weights: Json;
          mode_evaluations: Json;
          recommended_mode_code: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          vehicle_id?: string | null;
          distance_km: number;
          origin_label?: string | null;
          destination_label?: string | null;
          mcda_weights: Json;
          mode_evaluations: Json;
          recommended_mode_code: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          vehicle_id?: string | null;
          distance_km?: number;
          origin_label?: string | null;
          destination_label?: string | null;
          mcda_weights?: Json;
          mode_evaluations?: Json;
          recommended_mode_code?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      saved_trips: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          origin_label: string | null;
          destination_label: string | null;
          vehicle_id: string | null;
          distance_km: number;
          mcda_weights: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          origin_label?: string | null;
          destination_label?: string | null;
          vehicle_id?: string | null;
          distance_km: number;
          mcda_weights: Json;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          origin_label?: string | null;
          destination_label?: string | null;
          vehicle_id?: string | null;
          distance_km?: number;
          mcda_weights?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      fuel_budgets: {
        Row: {
          id: string;
          user_id: string;
          year: number;
          month: number;
          limit_amount: number;
          alert_threshold_percent: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          year: number;
          month: number;
          limit_amount: number;
          alert_threshold_percent?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          year?: number;
          month?: number;
          limit_amount?: number;
          alert_threshold_percent?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      weekly_fuel_budgets: {
        Row: {
          id: string;
          user_id: string;
          week_start: string;
          limit_amount: number;
          alert_threshold_percent: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          week_start: string;
          limit_amount: number;
          alert_threshold_percent?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          week_start?: string;
          limit_amount?: number;
          alert_threshold_percent?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      doe_etl_state: {
        Row: {
          id: number;
          last_website_fetch_at: string;
          last_trigger: string | null;
          last_run_id: string | null;
          updated_at: string;
        };
        Insert: {
          id?: number;
          last_website_fetch_at: string;
          last_trigger?: string | null;
          last_run_id?: string | null;
          updated_at?: string;
        };
        Update: {
          id?: number;
          last_website_fetch_at?: string;
          last_trigger?: string | null;
          last_run_id?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      doe_pending_downloads: {
        Row: {
          id: number;
          region_code: string;
          bulletin_date: string;
          slug: string;
          source_url: string;
          last_error: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: number;
          region_code: string;
          bulletin_date: string;
          slug: string;
          source_url: string;
          last_error?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: number;
          region_code?: string;
          bulletin_date?: string;
          slug?: string;
          source_url?: string;
          last_error?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      doe_etl_runs: {
        Row: {
          id: string;
          run_at: string;
          workflow: 'weekly' | 'pending-retry' | 'fuel-news';
          status: 'success' | 'partial' | 'failed';
          trigger_source: string | null;
          github_run_id: string | null;
          github_run_number: number | null;
          github_branch: string | null;
          github_run_attempt: number;
          regions_ok: number;
          regions_failed: number;
          regions_skipped: number;
          region_results: Json | null;
          duration_s: number | null;
          error_summary: string | null;
          started_at: string;
          ended_at: string;
          failure_reason: string | null;
          failed_step: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          run_at?: string;
          workflow: 'weekly' | 'pending-retry' | 'fuel-news';
          status: 'success' | 'partial' | 'failed';
          trigger_source?: string | null;
          github_run_id?: string | null;
          github_run_number?: number | null;
          github_branch?: string | null;
          github_run_attempt?: number;
          regions_ok?: number;
          regions_failed?: number;
          regions_skipped?: number;
          region_results?: Json | null;
          duration_s?: number | null;
          error_summary?: string | null;
          started_at?: string;
          ended_at?: string;
          failure_reason?: string | null;
          failed_step?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          run_at?: string;
          workflow?: 'weekly' | 'pending-retry' | 'fuel-news';
          status?: 'success' | 'partial' | 'failed';
          trigger_source?: string | null;
          github_run_id?: string | null;
          github_run_number?: number | null;
          github_branch?: string | null;
          github_run_attempt?: number;
          regions_ok?: number;
          regions_failed?: number;
          regions_skipped?: number;
          region_results?: Json | null;
          duration_s?: number | null;
          error_summary?: string | null;
          started_at?: string;
          ended_at?: string;
          failure_reason?: string | null;
          failed_step?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      fuel_stations: {
        Row: {
          id: string;
          google_place_id: string | null;
          name: string;
          address: string | null;
          region_id: string | null;
          oil_company_id: string;
          latitude: number | null;
          longitude: number | null;
          brand_label: string | null;
          source_type: 'community' | 'official_directory';
          source_url: string | null;
          source_station_id: string | null;
          directory_key: string | null;
          city: string | null;
          province: string | null;
          directory_region: string | null;
          fuel_types: Json | null;
          operating_hours: string | null;
          last_synced_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          google_place_id?: string | null;
          name: string;
          address?: string | null;
          region_id: string;
          oil_company_id: string;
          latitude?: number | null;
          longitude?: number | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          google_place_id?: string | null;
          name?: string;
          address?: string | null;
          region_id?: string;
          oil_company_id?: string;
          latitude?: number | null;
          longitude?: number | null;
          created_at?: string;
        };
        Relationships: [{
          foreignKeyName: 'fuel_stations_region_id_fkey';
          columns: ['region_id'];
          isOneToOne: false;
          referencedRelation: 'regions';
          referencedColumns: ['id'];
        }];
      };
      community_fuel_reports: {
        Row: {
          id: string;
          station_id: string;
          fuel_type_id: string;
          reported_price: number;
          reported_by: string;
          status: string;
          confirmation_count: number;
          dispute_count: number;
          notes: string | null;
          verified_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          station_id: string;
          fuel_type_id: string;
          reported_price: number;
          reported_by: string;
          status?: string;
          confirmation_count?: number;
          dispute_count?: number;
          notes?: string | null;
          verified_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          station_id?: string;
          fuel_type_id?: string;
          reported_price?: number;
          reported_by?: string;
          status?: string;
          confirmation_count?: number;
          dispute_count?: number;
          notes?: string | null;
          verified_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      fresh_verified_community_prices: {
        Row: {
          report_id: string;
          station_id: string;
          fuel_type_id: string;
          reported_price: number;
          verified_at: string;
          reported_at: string;
          expires_at: string;
          google_place_id: string | null;
          station_name: string;
          oil_company_id: string;
          region_id: string;
          address: string | null;
          latitude: number | null;
          longitude: number | null;
        };
        Relationships: [];
      };
      region_bulletin_weeks: {
        Row: {
          region_id: string;
          region_code: string;
          bulletin_id: string;
          bulletin_date: string;
          data_freshness_days: number | null;
          last_loaded_at: string | null;
          price_count: number;
        };
        Relationships: [];
      };
    };
    Functions: {
      get_or_create_google_fuel_station: {
        Args: { p_google_place_id: string; p_name: string; p_oil_company_id: string; p_region_id: string; p_latitude: number; p_longitude: number; p_address: string };
        Returns: string;
      };

      save_doe_etl_run: {
        Args: {
          p_workflow: string;
          p_status: string;
          p_started_at: string;
          p_ended_at: string;
          p_trigger_source: string;
          p_github_run_id: string | null;
          p_github_run_attempt: number;
          p_regions_ok: number;
          p_regions_failed: number;
          p_regions_skipped: number;
          p_duration_s: number;
          p_failure_reason: string | null;
          p_failed_step: string | null;
          p_github_run_number?: number | null;
          p_github_branch?: string | null;
          p_region_results?: Json | null;
        };
        Returns: Database['public']['Tables']['doe_etl_runs']['Row'];
      };
      submit_community_fuel_report: {
        Args: {
          p_station_id: string;
          p_fuel_type_id: string;
          p_reported_price: number;
          p_notes?: string | null;
        };
        Returns: string;
      };
      set_price_vote: {
        Args: { p_report_id: string; p_vote: number };
        Returns: undefined;
      };
      dispute_community_price: {
        Args: { p_report_id: string };
        Returns: undefined;
      };
      confirm_community_fuel_report: {
        Args: {
          p_report_id: string;
          p_observed_price?: number | null;
        };
        Returns: undefined;
      };
      delete_community_fuel_report: {
        Args: {
          p_report_id: string;
        };
        Returns: undefined;
      };
      create_fuel_station: {
        Args: {
          p_name: string;
          p_oil_company_id: string;
          p_region_id: string;
          p_latitude: number;
          p_longitude: number;
          p_address?: string | null;
          p_brand_label?: string | null;
        };
        Returns: string;
      };
      ensure_oil_company: {
        Args: {
          p_name: string;
        };
        Returns: string;
      };
      find_user_by_email: {
        Args: {
          lookup_email: string;
        };
        Returns: {
          id: string;
          full_name: string | null;
        }[];
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}
