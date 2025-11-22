-- Create enum types
CREATE TYPE vehicle_type AS ENUM ('van', 'truck', 'bike', 'electric_van');
CREATE TYPE delivery_status AS ENUM ('pending', 'in_progress', 'completed', 'cancelled');

-- Create vehicles table
CREATE TABLE public.vehicles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  type vehicle_type NOT NULL,
  capacity_kg DECIMAL(10, 2) NOT NULL,
  co2_per_km DECIMAL(10, 4) NOT NULL, -- kg CO2 per kilometer
  available BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Create routes table
CREATE TABLE public.routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id UUID REFERENCES public.vehicles(id),
  total_distance_km DECIMAL(10, 2),
  total_co2_kg DECIMAL(10, 4),
  total_weight_kg DECIMAL(10, 2),
  status delivery_status DEFAULT 'pending',
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Create deliveries table
CREATE TABLE public.deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id UUID REFERENCES public.routes(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL,
  address TEXT NOT NULL,
  latitude DECIMAL(10, 8) NOT NULL,
  longitude DECIMAL(11, 8) NOT NULL,
  weight_kg DECIMAL(10, 2) NOT NULL,
  priority TEXT NOT NULL,
  window_start TIME NOT NULL,
  window_end TIME NOT NULL,
  zone_name TEXT,
  sequence_number INTEGER,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deliveries ENABLE ROW LEVEL SECURITY;

-- Create policies for public access (adjust based on your auth requirements)
CREATE POLICY "Allow public read on vehicles" ON public.vehicles FOR SELECT USING (true);
CREATE POLICY "Allow public read on routes" ON public.routes FOR SELECT USING (true);
CREATE POLICY "Allow public insert on routes" ON public.routes FOR INSERT WITH CHECK (true);
CREATE POLICY "Allow public update on routes" ON public.routes FOR UPDATE USING (true);
CREATE POLICY "Allow public read on deliveries" ON public.deliveries FOR SELECT USING (true);
CREATE POLICY "Allow public insert on deliveries" ON public.deliveries FOR INSERT WITH CHECK (true);

-- Create function to update route updated_at
CREATE OR REPLACE FUNCTION update_route_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Create trigger for route updates
CREATE TRIGGER update_routes_updated_at
BEFORE UPDATE ON public.routes
FOR EACH ROW
EXECUTE FUNCTION update_route_timestamp();

-- Insert sample vehicles with realistic CO2 emissions
INSERT INTO public.vehicles (name, type, capacity_kg, co2_per_km) VALUES
('Van 1', 'van', 1000, 0.25),
('Van 2', 'van', 1000, 0.25),
('Electric Van 1', 'electric_van', 800, 0.05),
('Delivery Bike 1', 'bike', 30, 0.01),
('Truck 1', 'truck', 3000, 0.45);